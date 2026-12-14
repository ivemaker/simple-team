import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer, ViteDevServer } from 'vite';
import 'dotenv/config';
import { validateAndParseGoogleSheetsUrl, fetchGoogleSheetData } from './src/utils/googleSheetsServer';
import { resolveAndParseGoogleLink, getGoogleDefaultTitle } from './src/utils/googleLinksServer';
import { detectTextLang, hashText } from './src/utils/textLang';
import { inspectCardTranslationState } from './src/utils/cardTranslationPieces';
import {
  isAutoOrTechnicalCardTitle,
  sanitizeUserComment,
} from './server/attachmentTitleUtils';
import { st, ServerLang } from './server/i18n';
import {
  resolveMetaTagsForRequest,
  injectMetaTagsIntoHtml,
} from './server/metaTags';
import {
  ensureStorageBucket,
  getSupabaseAdmin,
  getSupabaseAdminSafe,
  getUserLang,
  requireOwnerAdmin,
  requireUser,
  canEditCard,
} from './server/supabase';
import {
  GeminiRateLimitError,
  geminiPost,
  logAiUsage,
  refreshEmbeddings,
  sleep,
  updateCardEmbedding,
} from './server/gemini';
import {
  HttpServiceError,
  MAX_UPLOAD_BYTES,
  applyGoogleLinkCardTitle,
  attachGoogleLinkForUser,
  describeAttachment,
  describeAttachmentWithTitle,
  generateTableSummaryWithGemini,
  maybeRenameCardFromAttachment,
  normalizeUploadMimeType,
  processGoogleLinkAttachment,
  sanitizeFileName,
  summarizeMergedCard,
  transcribeCardAudioWithTitle,
  transcribeVoiceMessage,
  uploadCardAttachmentBuffer,
} from './server/services/attachments';
import {
  embedCardForUser,
  runRoomAgentTurn,
  triggerCompression,
} from './server/services/agentCore';
import { createTelegramRouter } from './server/telegram/routes';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '70mb' }));

  void ensureStorageBucket();

  // API Endpoint: /api/agent
  app.post('/api/agent', async (req, res) => {
    let userLang: ServerLang = 'en';
    try {
      // 1. Authenticate via Bearer session JWT token
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const userId = user.id;
      userLang = await getUserLang(userId);

      const { action } = req.body || {};

      // Action: embed
      if (action === 'embed') {
        const result = await embedCardForUser({
          userId,
          cardId: req.body?.cardId,
          roomId: req.body?.roomId,
          supabase,
          channel: 'web',
        });
        return res.json(result);
      }

      // Action: chat
      if (action === 'chat') {
        const {
          roomId,
          message,
          attachment_url,
          attachment_content_type,
          attachment_description,
          attachment_storage_path,
          selected_card_ids,
        } = req.body || {};

        const result = await runRoomAgentTurn({
          user: { id: user.id, email: user.email },
          supabase,
          roomId,
          message,
          attachment_url,
          attachment_content_type,
          attachment_description,
          attachment_storage_path,
          selected_card_ids,
          channel: 'web',
        });

        if (result.shouldCompress && roomId) {
          res.once('finish', () => {
            triggerCompression(roomId, userId, 'web').catch((err) => {
              console.warn('Background compression error:', err);
            });
          });
        }

        return res.json(result.payload);
      }

      return res.status(400).json({ error: `Unknown action '${action}'. Expected 'embed' or 'chat'` });
    } catch (err: any) {
      if (err instanceof HttpServiceError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('API /api/agent error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      const statusCode = isRateLimit ? 429 : 502;
      const errorMessage = isRateLimit
        ? st(userLang, 'error.rate_limit_exceeded')
        : (err?.message || st(userLang, 'error.failed_to_get_reply'));

      return res.status(statusCode).json({
        error: errorMessage,
      });
    }
  });

  // API Endpoint: POST /api/links/google (unified endpoint for all Google Workspace & Drive links)
  app.post('/api/links/google', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { url, card_id, room_id, pos_x, pos_y, sticker_id, mode, userComment } = req.body || {};

      const result = await attachGoogleLinkForUser({
        userId: user.id,
        supabase,
        lang: reqLang,
        channel: 'web',
        url,
        card_id,
        room_id,
        pos_x,
        pos_y,
        sticker_id,
        mode,
        userComment,
      });

      return res.json(result);
    } catch (err: any) {
      if (err instanceof HttpServiceError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('/api/links/google error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/links/google/refresh
  app.post('/api/links/google/refresh', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { attachment_id } = req.body || {};

      if (!attachment_id || typeof attachment_id !== 'string') {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_id_required') });
      }

      const { data: att, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, content_type, table_snapshot, description')
        .eq('id', attachment_id)
        .is('deleted_at', null)
        .maybeSingle();

      if (attErr || !att) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      if (!att.card_id || !(await canEditCard(att.card_id, user.id, supabase))) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      const { data: cardRow } = await supabase
        .from('cards')
        .select('room_id, title')
        .eq('id', att.card_id)
        .maybeSingle();

      const { parsed, resolvedUrl, isPrivate: resolvePrivate } = await resolveAndParseGoogleLink(att.url || '');
      if (!parsed) {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_link') });
      }

      if (parsed.kind === 'sheet') {
        const validation = validateAndParseGoogleSheetsUrl(resolvedUrl);
        if (!validation.valid) {
          return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_sheet') });
        }

        const sheetData = await fetchGoogleSheetData(validation);
        const title = sheetData.title || st(reqLang, 'table.default_title');
        const snapshot = sheetData.snapshot;
        const not_public = sheetData.not_public;
        const description = not_public || !snapshot
          ? st(reqLang, 'table.not_public_desc', { title })
          : await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
        const snapshot_at = snapshot ? snapshot.fetched_at : new Date().toISOString();

        await supabase
          .from('attachments')
          .update({
            table_snapshot: snapshot,
            snapshot_at,
            description,
            description_translations: null,
          })
          .eq('id', attachment_id);

        return res.json({
          success: true,
          attachment_id,
          table_snapshot: snapshot,
          snapshot_at,
          description,
          title,
          not_public,
          is_private: not_public,
        });
      }

      const attachmentUrl = parsed.needsResolve ? resolvedUrl : (att.url || resolvedUrl);
      const processed = await processGoogleLinkAttachment(parsed, attachmentUrl, {
        userId: user.id,
        roomId: cardRow?.room_id || null,
        channel: 'web',
        attachmentId: att.id,
        lang: reqLang,
        initialPrivate: resolvePrivate,
      });

      const finalTitle = processed.preferredCardTitle || getGoogleDefaultTitle(parsed.kind, reqLang);

      await supabase
        .from('attachments')
        .update({
          ...(parsed.needsResolve && resolvedUrl !== att.url ? { url: resolvedUrl } : {}),
          description: processed.description,
          description_translations: null,
          is_processing: false,
        })
        .eq('id', attachment_id);

      await applyGoogleLinkCardTitle(
        supabase,
        att.card_id,
        cardRow?.title,
        finalTitle,
        false
      );

      await updateCardEmbedding(att.card_id, {
        userId: user.id,
        roomId: cardRow?.room_id || null,
        channel: 'web',
      });

      return res.json({
        success: true,
        attachment_id,
        description: processed.description,
        description_translations: null,
        title: finalTitle,
        kind: parsed.kind,
        is_private: processed.isPrivate,
        not_public: processed.isPrivate,
      });
    } catch (err: any) {
      console.error('/api/links/google/refresh error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/tables/google
  app.post('/api/tables/google', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { url, card_id, room_id, pos_x, pos_y, sticker_id, mode } = req.body || {};

      const validation = validateAndParseGoogleSheetsUrl(url);
      if (!validation.valid) {
        return res.status(400).json({ error: validation.errorMessage ? st(reqLang, validation.errorMessage) : st(reqLang, 'error.not_google_sheets_url') });
      }

      let targetRoomId: string | null = null;
      if (card_id) {
        const { data: targetCard, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id')
          .eq('id', card_id)
          .is('deleted_at', null)
          .maybeSingle();

        if (cardErr || !targetCard) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }
        targetRoomId = targetCard.room_id;
      } else if (room_id) {
        targetRoomId = room_id;
      } else {
        return res.status(400).json({ error: 'card_id or room_id is required' });
      }

      // Check edit permissions on room
      const { data: canEdit, error: permErr } = await supabase.rpc('user_can_edit_room', {
        target_room_id: targetRoomId,
        uid: user.id,
      });

      if (permErr || canEdit === false) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      // Fetch title and CSV snapshot from Google Sheets
      const sheetData = await fetchGoogleSheetData(validation);
      const title = sheetData.title || st(reqLang, 'table.default_title');
      const snapshot = sheetData.snapshot;
      const not_public = sheetData.not_public;

      let attachment_id: string | null = null;
      let card_ids: string[] = [];

      if (card_id) {
        card_ids = [card_id];
        if (mode === 'cover') {
          const { error: rpcErr } = await supabase.rpc('replace_card_cover', {
            p_card_id: card_id,
            p_requesting_user_id: user.id,
            p_url: validation.normalizedUrl,
            p_storage_path: null,
            p_content_type: 'application/vnd.google-apps.spreadsheet',
            p_description: null,
          });
          if (rpcErr) {
            console.error('replace_card_cover RPC error:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
        } else {
          const { error: rpcErr } = await supabase.rpc('attach_media_to_card', {
            target_card_id: card_id,
            requesting_user_id: user.id,
            p_url: validation.normalizedUrl,
            p_storage_path: null,
            p_content_type: 'application/vnd.google-apps.spreadsheet',
            p_description: null,
          });
          if (rpcErr) {
            console.error('attach_media_to_card RPC error:', rpcErr);
            return res.status(500).json({ error: rpcErr.message });
          }
        }

        const { data: attRow } = await supabase
          .from('attachments')
          .select('id')
          .eq('card_id', card_id)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        attachment_id = attRow?.id || null;
      } else if (room_id) {
        if (sticker_id) {
          const { data: targetStk } = await supabase
            .from('cards')
            .select('id, title, sticker_locked')
            .eq('id', sticker_id)
            .eq('room_id', room_id)
            .eq('type', 'sticker')
            .is('deleted_at', null)
            .maybeSingle();
          if (targetStk?.sticker_locked) {
            const stTitle = (targetStk.title || st(reqLang, 'format.sticker')).trim();
            return res.status(400).json({ error: st(reqLang, 'sticker.locked_target', { title: stTitle }) });
          }
        }
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('create_media_cards', {
          target_room_id: room_id,
          requesting_user_id: user.id,
          files: [
            {
              url: validation.normalizedUrl,
              storage_path: null,
              content_type: 'application/vnd.google-apps.spreadsheet',
              name: title,
            },
          ],
          p_x: typeof pos_x === 'number' ? pos_x : 0,
          p_y: typeof pos_y === 'number' ? pos_y : 0,
          p_sticker_id: sticker_id || null,
        });

        if (rpcErr) {
          console.error('create_media_cards RPC error:', rpcErr);
          return res.status(500).json({ error: rpcErr.message });
        }

        if (Array.isArray(rpcRes) && rpcRes.length > 0) {
          const createdCard = rpcRes[0];
          const newCardId = createdCard.card_id || createdCard.id;
          if (newCardId) {
            card_ids = [newCardId];
            const { data: attRow } = await supabase
              .from('attachments')
              .select('id')
              .eq('card_id', newCardId)
              .is('deleted_at', null)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            attachment_id = attRow?.id || null;
          }
        }
      }

      // Generate description
      let description = '';
      if (not_public || !snapshot) {
        description = st(reqLang, 'table.not_public_desc', { title });
      } else {
        description = await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
      }

      if (attachment_id) {
        await supabase
          .from('attachments')
          .update({
            table_snapshot: snapshot,
            snapshot_at: snapshot ? snapshot.fetched_at : new Date().toISOString(),
            description,
          })
          .eq('id', attachment_id);
      }

      return res.json({
        attachment_id,
        card_ids,
        title,
        not_public,
      });
    } catch (err: any) {
      console.error('/api/tables/google error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: POST /api/tables/refresh
  app.post('/api/tables/refresh', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { attachment_id } = req.body || {};
      if (!attachment_id) {
        return res.status(400).json({ error: 'attachment_id is required' });
      }

      const { data: att, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, content_type, table_snapshot, description')
        .eq('id', attachment_id)
        .is('deleted_at', null)
        .maybeSingle();

      if (attErr || !att) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      const { data: cardRow } = await supabase
        .from('cards')
        .select('room_id')
        .eq('id', att.card_id)
        .maybeSingle();

      if (cardRow?.room_id) {
        const { data: hasAccess } = await supabase.rpc('user_has_room_access', {
          target_room_id: cardRow.room_id,
          uid: user.id,
        });
        if (!hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
      }

      const validation = validateAndParseGoogleSheetsUrl(att.url);
      if (!validation.valid) {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_not_google_sheet') });
      }

      const sheetData = await fetchGoogleSheetData(validation);
      const title = sheetData.title || st(reqLang, 'table.default_title');
      const snapshot = sheetData.snapshot;
      const not_public = sheetData.not_public;

      let description = att.description || '';
      if (not_public || !snapshot) {
        description = st(reqLang, 'table.not_public_desc', { title });
      } else {
        description = await generateTableSummaryWithGemini(title, snapshot, geminiPost, reqLang);
      }

      const snapshot_at = snapshot ? snapshot.fetched_at : new Date().toISOString();

      await supabase
        .from('attachments')
        .update({
          table_snapshot: snapshot,
          snapshot_at,
          description,
        })
        .eq('id', attachment_id);

      return res.json({
        success: true,
        table_snapshot: snapshot,
        snapshot_at,
        description,
        not_public,
      });
    } catch (err: any) {
      console.error('/api/tables/refresh error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error' });
    }
  });

  // API Endpoint: /api/cards/summarize-merge
  app.post('/api/cards/summarize-merge', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);
      const { cardId, roomId } = req.body || {};
      if (!cardId) {
        return res.status(400).json({ error: 'cardId is required' });
      }

      // Check card existence and access
      const { data: targetCard, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, body_processing')
        .eq('id', cardId)
        .is('deleted_at', null)
        .maybeSingle();

      if (cardErr || !targetCard) {
        return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
      }

      const targetRoomId = roomId || targetCard.room_id;
      if (targetRoomId) {
        const { data: hasAccess } = await supabase.rpc('user_has_room_access', {
          target_room_id: targetRoomId,
          uid: user.id,
        });
        if (!hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
      }

      // Respond immediately to keep request non-blocking
      res.json({ success: true, processing: true });

      // Run summarization in background with 90s safety timeout
      (async () => {
        let timeoutHandle: NodeJS.Timeout | null = null;
        const timeoutPromise = new Promise<null>((resolve) => {
          timeoutHandle = setTimeout(() => {
            console.warn(`summarizeMergedCard timed out after 90s for card ${cardId}`);
            resolve(null);
          }, 90000);
        });

        const summarizePromise = summarizeMergedCard(cardId, user.id, targetRoomId, 'web');
        await Promise.race([summarizePromise, timeoutPromise]).finally(() => {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        });
      })();
    } catch (err: any) {
      console.error('/api/cards/summarize-merge handler error:', err);
      const errLang = await getUserLang(req.body?.userId);
      return res.status(500).json({ error: err.message || st(errLang, 'error.merge_processing_failed') });
    }
  });


  // API Endpoint: /api/storage/upload
  app.post('/api/storage/upload', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const userId = user.id;
      const reqLang = await getUserLang(userId);

      const {
        cardId,
        fileName,
        fileBase64,
        contentType,
        forChat,
        forVoice,
        isVoiceMessage: reqIsVoiceMessage,
        durationSec: reqDurationSec,
        cardTitles: reqCardTitles,
        roomId: reqRoomId,
        replaceCover,
        recropCover,
        targetAttachmentId,
        uploadOnly,
        forceInside,
        userComment: reqUserComment,
      } = req.body || {};

      const isChatMode = Boolean(forChat || forVoice);
      if (typeof fileBase64 !== 'string' || !fileBase64 || (!isChatMode && !cardId && !uploadOnly)) {
        return res.status(400).json({
          error:
            isChatMode || uploadOnly
              ? st(reqLang, 'error.file_base64_required')
              : st(reqLang, 'error.card_and_file_required'),
        });
      }

      const cleanBase64 = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length > MAX_UPLOAD_BYTES) {
        return res.status(413).json({ error: st(reqLang, 'error.file_too_large_50mb') });
      }

      const parsedDurationSec =
        typeof reqDurationSec === 'number'
          ? reqDurationSec
          : reqDurationSec
          ? parseFloat(reqDurationSec)
          : undefined;
      const parsedCardTitles = Array.isArray(reqCardTitles) ? reqCardTitles : undefined;

      if (isChatMode) {
        if (!reqRoomId || typeof reqRoomId !== 'string') {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }
        const { data: hasAccess, error: accessErr } = await supabase.rpc('user_has_room_access', {
          target_room_id: reqRoomId,
          uid: userId,
        });
        if (accessErr || !hasAccess) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        const safeName = sanitizeFileName(fileName || 'chat_file.bin');
        const timestamp = Date.now();
        const mimeType = normalizeUploadMimeType(contentType, fileName);
        const storagePath = `chat-uploads/${userId}/${timestamp}_${safeName}`;

        let { error: uploadError } = await supabase.storage
          .from('attachments')
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: true,
          });

        if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
          const retryRes = await supabase.storage
            .from('attachments')
            .upload(storagePath, buffer, {
              contentType: 'application/octet-stream',
              upsert: true,
            });
          uploadError = retryRes.error;
        }

        let publicUrl = '';
        if (uploadError) {
          console.error('Supabase storage upload error (forChat):', uploadError);
          publicUrl = `data:${mimeType};base64,${cleanBase64}`;
        } else {
          const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
          publicUrl = pubData.publicUrl;
        }

        const isVoiceMessage = Boolean(
          reqIsVoiceMessage ||
          forVoice ||
          mimeType.startsWith('audio/') ||
          safeName.includes('voice_message')
        );

        let description: string | null = null;
        if (isVoiceMessage) {
          description = await transcribeVoiceMessage(cleanBase64, mimeType, {
            durationSec: parsedDurationSec,
            cardTitles: parsedCardTitles,
            userId,
            roomId: reqRoomId,
            channel: 'web',
          });
        } else {
          description = await describeAttachment(cleanBase64, mimeType, {
            userId,
            roomId: reqRoomId,
            channel: 'web',
            fileName: fileName || safeName,
            fileSize: buffer.length,
          });
        }

        return res.json({
          url: publicUrl,
          contentType: mimeType,
          description: description || null,
          storagePath,
        });
      }

      if (uploadOnly) {
        if (!reqRoomId || typeof reqRoomId !== 'string') {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }
        const { data: canEditRoom, error: permErr } = await supabase.rpc('user_can_edit_room', {
          target_room_id: reqRoomId,
          uid: userId,
        });
        if (permErr || canEditRoom !== true) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
        }

        const safeName = sanitizeFileName(fileName || 'attachment.png');
        const timestamp = Date.now();
        const mimeType = normalizeUploadMimeType(contentType, fileName);
        const storagePath = `media-uploads/${userId}/${timestamp}_${safeName}`;

        let { error: uploadError } = await supabase.storage
          .from('attachments')
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: true,
          });

        if (uploadError && uploadError.message?.toLowerCase().includes('mime type')) {
          const retryRes = await supabase.storage
            .from('attachments')
            .upload(storagePath, buffer, {
              contentType: 'application/octet-stream',
              upsert: true,
            });
          uploadError = retryRes.error;
        }

        if (uploadError) {
          console.error('Supabase storage upload error (uploadOnly):', uploadError);
          return res.status(500).json({ error: st(reqLang, 'error.storage_upload_failed', { message: uploadError.message }) });
        }

        const { data: pubData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
        const nameWithoutExt = fileName
          ? fileName.replace(/\.[^/.]+$/, '')
          : safeName.replace(/\.[^/.]+$/, '');

        const textDescription: string | null = req.body?.description || null;

        return res.json({
          url: pubData.publicUrl,
          storage_path: storagePath,
          content_type: mimeType,
          name: nameWithoutExt,
          description: textDescription,
        });
      }

      // Default Mode: card attachment via shared attachments service
      const result = await uploadCardAttachmentBuffer({
        userId,
        supabase,
        lang: reqLang,
        channel: 'web',
        cardId,
        buffer,
        cleanBase64,
        fileName,
        contentType,
        replaceCover: Boolean(replaceCover),
        recropCover: Boolean(recropCover),
        targetAttachmentId,
        forceInside: Boolean(forceInside),
        initialDescription: req.body?.description || null,
        userComment: reqUserComment,
        durationSec: parsedDurationSec,
      });

      res.json(result.payload);
      if (result.backgroundPromise) {
        void result.backgroundPromise;
      }
      return;
    } catch (err: any) {
      if (err instanceof HttpServiceError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Storage upload handler error:', err);
      return res.status(500).json({ error: err.message || 'Internal server error uploading file' });
    }
  });

  // API Endpoint: /api/attachments/process
  // Generates AI description / transcription for an attachment in background
  app.post('/api/attachments/process', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const userId = user.id;
      const reqLang = await getUserLang(userId);

      const {
        attachmentId,
        fileBase64,
        contentType: reqContentType,
        roomId: reqRoomId,
        userComment: reqUserComment,
      } = req.body || {};
      const cleanUserComment = sanitizeUserComment(reqUserComment);

      if (!attachmentId || typeof attachmentId !== 'string') {
        return res.status(400).json({ error: st(reqLang, 'error.attachment_id_required') });
      }

      if (typeof fileBase64 === 'string' && fileBase64.length > 0) {
        const preClean = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
        if (Buffer.from(preClean, 'base64').length > MAX_UPLOAD_BYTES) {
          return res.status(413).json({ error: st(reqLang, 'error.file_too_large_50mb') });
        }
      }

      const { data: attRow, error: attErr } = await supabase
        .from('attachments')
        .select('id, card_id, url, storage_path, content_type, description, deleted_at')
        .eq('id', attachmentId)
        .maybeSingle();

      if (attErr || !attRow || attRow.deleted_at) {
        return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
      }

      const cardId = attRow.card_id;
      if (!cardId || !(await canEditCard(cardId, userId, supabase))) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room_edit') });
      }

      const hasExistingDescription =
        typeof attRow.description === 'string' && attRow.description.trim().length > 0;
      if (!hasExistingDescription) {
        try {
          await supabase
            .from('attachments')
            .update({ is_processing: true })
            .eq('id', attachmentId);
        } catch (flagErr) {
          console.warn(`Failed to set is_processing = true for attachment ${attachmentId}:`, flagErr);
        }
      }

      // Respond immediately to the client only after auth & edit permission checks succeed
      res.json({ success: true, message: 'Processing started', attachmentId });

      // Run description & transcription in background
      (async () => {
        const adminSb = getSupabaseAdmin();
        try {
          let cardRoomId = reqRoomId || null;
          let initialCardTitle: string | null = null;
          if (cardId) {
            const { data: cRow } = await adminSb
              .from('cards')
              .select('room_id, title')
              .eq('id', cardId)
              .maybeSingle();
            if (!cardRoomId) cardRoomId = cRow?.room_id || null;
            initialCardTitle = cRow?.title ?? null;
          }

          const canAttemptSmartRename = isAutoOrTechnicalCardTitle(initialCardTitle);

          let cleanBase64 = typeof fileBase64 === 'string' && fileBase64
            ? (fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64)
            : null;
          const mimeType = (reqContentType || attRow.content_type || '').split(';')[0].trim().toLowerCase();

          // If base64 wasn't provided, download from storage
          if (!cleanBase64 && attRow.storage_path) {
            try {
              const { data: fileBlob, error: dlErr } = await adminSb.storage
                .from('attachments')
                .download(attRow.storage_path);
              if (!dlErr && fileBlob) {
                const arrayBuf = await fileBlob.arrayBuffer();
                cleanBase64 = Buffer.from(arrayBuf).toString('base64');
              }
            } catch (dlException) {
              console.warn(`Failed to download storage file for attachment ${attachmentId}:`, dlException);
            }
          }

          if (!cleanBase64) {
            console.warn(`Cannot process attachment ${attachmentId}: no file content available`);
            await adminSb.from('attachments').update({ is_processing: false }).eq('id', attachmentId);
            return;
          }

          // 90-second timeout protection
          let timeoutHandle: NodeJS.Timeout | null = null;
          const timeoutPromise = new Promise<null>((resolve) => {
            timeoutHandle = setTimeout(() => {
              console.warn(`describeAttachment timed out after 90s for attachment ${attachmentId}`);
              resolve(null);
            }, 90000);
          });

          const isAudio = mimeType.startsWith('audio/');
          const descPromise = isAudio
            ? transcribeCardAudioWithTitle(cleanBase64, mimeType, {
                userId,
                roomId: cardRoomId,
                channel: 'web',
                includeTitle: canAttemptSmartRename,
                userComment: canAttemptSmartRename ? cleanUserComment : null,
              })
            : describeAttachmentWithTitle(cleanBase64, mimeType, {
                userId,
                roomId: cardRoomId,
                channel: 'web',
                attachmentId,
                fileName: attRow.storage_path
                  ? attRow.storage_path.split('/').pop()?.replace(/^\d+_/, '') || attRow.storage_path.split('/').pop()
                  : '',
                fileSize: cleanBase64 ? Buffer.from(cleanBase64, 'base64').length : null,
                includeTitle: canAttemptSmartRename,
                userComment: cleanUserComment,
              });

          const aiResult = await Promise.race([descPromise, timeoutPromise]).finally(() => {
            if (timeoutHandle) clearTimeout(timeoutHandle);
          });
          const descText = aiResult?.description ?? null;

          if (descText) {
            await adminSb
              .from('attachments')
              .update({ description: descText })
              .eq('id', attachmentId);

            if (canAttemptSmartRename && aiResult?.title) {
              await maybeRenameCardFromAttachment(adminSb, cardId, initialCardTitle, aiResult.title);
            }

            await updateCardEmbedding(cardId, {
              userId,
              roomId: cardRoomId,
              channel: 'web',
            });

            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);
          } else {
            console.warn(`describeAttachment returned empty or failed for attachment ${attachmentId}`);
            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);

            await updateCardEmbedding(cardId, {
              userId,
              roomId: cardRoomId,
              channel: 'web',
            });
          }
        } catch (procErr: any) {
          console.error(`Error processing attachment ${attachmentId}:`, procErr?.message || procErr);
          try {
            await adminSb
              .from('attachments')
              .update({ is_processing: false })
              .eq('id', attachmentId);
          } catch {}
        }
      })();
    } catch (err: any) {
      console.error('/api/attachments/process error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || 'Internal server error' });
      }
    }
  });

  // API Endpoint: POST /api/translate
  app.post('/api/translate', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
      }

      reqLang = await getUserLang(user.id);

      const { kind, id, target } = req.body || {};
      const validKinds = ['card_body', 'attachment', 'message', 'message_transcript', 'memory'] as const;
      if (
        typeof kind !== 'string' ||
        !validKinds.includes(kind as any) ||
        typeof id !== 'string' ||
        !id.trim() ||
        (target !== 'en' && target !== 'ru')
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanId = id.trim();
      const targetLang: ServerLang = target;

      const hasAnyRoomAccess = async (roomIds: Array<string | null | undefined>): Promise<boolean> => {
        const uniqueRoomIds = Array.from(new Set(roomIds.filter((r): r is string => Boolean(r))));
        for (const rId of uniqueRoomIds) {
          const { data: ok } = await supabase.rpc('user_has_room_access', {
            target_room_id: rId,
            uid: user.id,
          });
          if (ok) return true;
        }
        return false;
      };

      let tableName: 'cards' | 'attachments' | 'agent_messages' | 'memory_chunks' = 'cards';
      let transCol: 'body_translations' | 'description_translations' | 'translations' | 'summary_translations' =
        'body_translations';
      let transKey: string = targetLang;
      let sourceText = '';
      let existingTranslations: Record<string, string> = {};
      let roomIdForLog: string | null = null;

      if (kind === 'card_body') {
        tableName = 'cards';
        transCol = 'body_translations';
        transKey = targetLang;

        const { data: card, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id, child_room_id, body, body_translations, deleted_at')
          .eq('id', cleanId)
          .maybeSingle();

        if (cardErr || !card || card.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }

        const allowed = await hasAnyRoomAccess([card.room_id, card.child_room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = card.room_id || card.child_room_id || null;
        sourceText = card.body || '';
        existingTranslations =
          card.body_translations && typeof card.body_translations === 'object' ? card.body_translations : {};
      } else if (kind === 'attachment') {
        tableName = 'attachments';
        transCol = 'description_translations';
        transKey = targetLang;

        const { data: att, error: attErr } = await supabase
          .from('attachments')
          .select('id, card_id, description, description_translations, deleted_at')
          .eq('id', cleanId)
          .maybeSingle();

        if (attErr || !att || att.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.attachment_not_found') });
        }

        const { data: card, error: cardErr } = await supabase
          .from('cards')
          .select('id, room_id, child_room_id, deleted_at')
          .eq('id', att.card_id)
          .maybeSingle();

        if (cardErr || !card || card.deleted_at) {
          return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
        }

        const allowed = await hasAnyRoomAccess([card.room_id, card.child_room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = card.room_id || card.child_room_id || null;
        sourceText = att.description || '';
        existingTranslations =
          att.description_translations && typeof att.description_translations === 'object'
            ? att.description_translations
            : {};
      } else if (kind === 'message' || kind === 'message_transcript') {
        tableName = 'agent_messages';
        transCol = 'translations';
        transKey = kind === 'message_transcript' ? `transcript_${targetLang}` : targetLang;

        const { data: msg, error: msgErr } = await supabase
          .from('agent_messages')
          .select('id, room_id, content, attachment_description, translations')
          .eq('id', cleanId)
          .maybeSingle();

        if (msgErr || !msg) {
          return res.status(404).json({ error: st(reqLang, 'error.translate_not_found') });
        }

        const allowed = await hasAnyRoomAccess([msg.room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = msg.room_id || null;
        sourceText = kind === 'message_transcript' ? msg.attachment_description || '' : msg.content || '';
        existingTranslations =
          msg.translations && typeof msg.translations === 'object' ? msg.translations : {};
      } else if (kind === 'memory') {
        tableName = 'memory_chunks';
        transCol = 'summary_translations';
        transKey = targetLang;

        const { data: chunk, error: chunkErr } = await supabase
          .from('memory_chunks')
          .select('id, room_id, summary, summary_translations')
          .eq('id', cleanId)
          .maybeSingle();

        if (chunkErr || !chunk) {
          return res.status(404).json({ error: st(reqLang, 'error.translate_not_found') });
        }

        const allowed = await hasAnyRoomAccess([chunk.room_id]);
        if (!allowed) {
          return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
        }

        roomIdForLog = chunk.room_id || null;
        sourceText = chunk.summary || '';
        existingTranslations =
          chunk.summary_translations && typeof chunk.summary_translations === 'object'
            ? chunk.summary_translations
            : {};
      }

      const cachedValue = existingTranslations[transKey];
      if (typeof cachedValue === 'string' && cachedValue.trim().length > 0) {
        return res.json({ text: cachedValue, cached: true });
      }

      if (!sourceText || !String(sourceText).trim()) {
        return res.json({ text: '', cached: true });
      }

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const translateSystemPrompt = `Translate the text into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Output only the translation.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: translateSystemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: String(sourceText) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: roomIdForLog,
        channel: 'web',
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const translatedText = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      if (!translatedText) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      // Re-read latest translations column to avoid overwriting concurrent translations without touching updated_at
      const { data: freshRow } = await supabase
        .from(tableName)
        .select(transCol)
        .eq('id', cleanId)
        .maybeSingle();

      const freshTranslations =
        freshRow && (freshRow as any)[transCol] && typeof (freshRow as any)[transCol] === 'object'
          ? (freshRow as any)[transCol]
          : existingTranslations;

      const updatedTranslations = {
        ...freshTranslations,
        [transKey]: translatedText,
      };

      const { error: saveErr } = await supabase
        .from(tableName)
        .update({ [transCol]: updatedTranslations })
        .eq('id', cleanId);

      if (saveErr) {
        console.warn(`Failed to save translation (${tableName}.${transCol}) for ${cleanId}:`, saveErr.message);
      }

      return res.json({ text: translatedText, cached: false });
    } catch (err: any) {
      console.error('API /api/translate error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  // API Endpoint: POST /api/translate-card
  app.post('/api/translate-card', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
      }

      const supabase = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
      }

      reqLang = await getUserLang(user.id);

      const { card_id, target } = req.body || {};
      if (typeof card_id !== 'string' || !card_id.trim() || (target !== 'en' && target !== 'ru')) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanCardId = card_id.trim();
      const targetLang: ServerLang = target;

      const { data: card, error: cardErr } = await supabase
        .from('cards')
        .select('id, room_id, child_room_id, type, title, body, title_translations, body_translations, checklist, checklist_translations, deleted_at')
        .eq('id', cleanCardId)
        .maybeSingle();

      if (cardErr || !card || card.deleted_at) {
        return res.status(404).json({ error: st(reqLang, 'error.card_not_found') });
      }

      const roomIdsToCheck = Array.from(
        new Set([card.room_id, card.child_room_id].filter((r): r is string => Boolean(r)))
      );
      let allowed = false;
      for (const rId of roomIdsToCheck) {
        const { data: ok } = await supabase.rpc('user_has_room_access', {
          target_room_id: rId,
          uid: user.id,
        });
        if (ok) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
      }

      const roomIdForLog = card.room_id || card.child_room_id || null;

      // Load live attachments for non-sticker cards
      const fetchLiveAttachments = async () => {
        if (card.type === 'sticker') return [];
        const { data: atts } = await supabase
          .from('attachments')
          .select('id, description, description_translations')
          .eq('card_id', cleanCardId)
          .is('deleted_at', null);
        return Array.isArray(atts) ? atts : [];
      };

      const initialAttachments = await fetchLiveAttachments();
      const initialState = inspectCardTranslationState(card as any, targetLang, initialAttachments);

      const toAttachmentPayload = (atts: Array<{ id: string; description_translations?: any }>) => {
        const map: Record<string, Record<string, string> | null> = {};
        for (const a of atts) {
          if (a && a.id) {
            map[a.id] =
              a.description_translations && typeof a.description_translations === 'object'
                ? a.description_translations
                : null;
          }
        }
        return map;
      };

      if (initialState.untranslatedPieces.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          card: {
            title_translations: card.title_translations || null,
            body_translations: card.body_translations || null,
            checklist_translations: card.checklist_translations || null,
          },
          attachments: toAttachmentPayload(initialAttachments),
        });
      }

      // Build single batch: up to 30 pieces & 4000 chars total; any piece > 1500 chars goes alone
      const batch: Array<{ k: string; text: string }> = [];
      let batchChars = 0;
      for (const piece of initialState.untranslatedPieces) {
        const len = piece.text.length;
        if (len > 1500) {
          if (batch.length === 0) {
            batch.push(piece);
          }
          break;
        }
        if (batch.length >= 30 || (batch.length > 0 && batchChars + len > 4000)) {
          break;
        }
        batch.push(piece);
        batchChars += len;
      }

      const sourceByKey = new Map<string, string>();
      for (const p of batch) {
        sourceByKey.set(p.k, p.text);
      }

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const systemPrompt = `Translate each item in the input JSON array from its source language into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Return ONLY a valid JSON array of objects [{"k": "...", "text": "..."}] preserving exact "k" keys.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: JSON.stringify(batch) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: roomIdForLog,
        channel: 'web',
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const rawOutput = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      let parsedItems: unknown = null;
      if (rawOutput) {
        const cleanedJson = rawOutput
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        try {
          parsedItems = JSON.parse(cleanedJson);
        } catch {
          parsedItems = null;
        }
      }

      const translatedMap = new Map<string, string>();
      if (Array.isArray(parsedItems)) {
        for (const item of parsedItems) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as any).k === 'string' &&
            typeof (item as any).text === 'string'
          ) {
            const k = (item as any).k;
            const translatedText = (item as any).text.trim();
            if (sourceByKey.has(k) && translatedText.length > 0) {
              translatedMap.set(k, translatedText);
            }
          }
        }
      }

      if (translatedMap.size === 0) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      // Persist hashed translations (title & checklist entries) atomically via RPC
      let pTitle: { h: string; t: string } | null = null;
      const pEntries: Record<string, { h: string; t: string }> = {};

      const titleTrans = translatedMap.get('title');
      if (titleTrans !== undefined) {
        const src = sourceByKey.get('title') || '';
        pTitle = { h: hashText(src), t: titleTrans };
      }

      for (const [k, translatedVal] of translatedMap.entries()) {
        if (k.startsWith('entry:')) {
          const entryKey = k.slice('entry:'.length);
          const src = sourceByKey.get(k) || '';
          if (entryKey) {
            pEntries[entryKey] = { h: hashText(src), t: translatedVal };
          }
        }
      }

      if (pTitle !== null || Object.keys(pEntries).length > 0) {
        const { error: rpcErr } = await supabase.rpc('save_card_translations', {
          p_card: cleanCardId,
          p_lang: targetLang,
          p_title: pTitle,
          p_entries: pEntries,
        });
        if (rpcErr) {
          console.warn(`save_card_translations RPC error for card ${cleanCardId}:`, rpcErr.message);
        }
      }

      // Persist body translation (read-merge-write without touching updated_at)
      const bodyTrans = translatedMap.get('body');
      if (bodyTrans !== undefined) {
        const { data: freshBodyRow } = await supabase
          .from('cards')
          .select('body_translations')
          .eq('id', cleanCardId)
          .maybeSingle();

        const baseBodyTranslations =
          freshBodyRow?.body_translations && typeof freshBodyRow.body_translations === 'object'
            ? freshBodyRow.body_translations
            : card.body_translations && typeof card.body_translations === 'object'
            ? card.body_translations
            : {};

        const { error: bodySaveErr } = await supabase
          .from('cards')
          .update({
            body_translations: {
              ...baseBodyTranslations,
              [targetLang]: bodyTrans,
            },
          })
          .eq('id', cleanCardId);

        if (bodySaveErr) {
          console.warn(`Failed to save body_translations for card ${cleanCardId}:`, bodySaveErr.message);
        }
      }

      // Persist attachment description translations (read-merge-write without touching updated_at)
      for (const [k, translatedVal] of translatedMap.entries()) {
        if (!k.startsWith('attachment:')) continue;
        const attId = k.slice('attachment:'.length);
        if (!attId) continue;

        const { data: freshAttRow } = await supabase
          .from('attachments')
          .select('description_translations')
          .eq('id', attId)
          .maybeSingle();

        const baseAttTrans =
          freshAttRow?.description_translations && typeof freshAttRow.description_translations === 'object'
            ? freshAttRow.description_translations
            : {};

        const { error: attSaveErr } = await supabase
          .from('attachments')
          .update({
            description_translations: {
              ...baseAttTrans,
              [targetLang]: translatedVal,
            },
          })
          .eq('id', attId);

        if (attSaveErr) {
          console.warn(`Failed to save description_translations for attachment ${attId}:`, attSaveErr.message);
        }
      }

      // Re-read card and live attachments to return fresh state & accurate remaining count
      const [{ data: freshCard }, freshAttachments] = await Promise.all([
        supabase
          .from('cards')
          .select('id, type, title, body, title_translations, body_translations, checklist, checklist_translations')
          .eq('id', cleanCardId)
          .maybeSingle(),
        fetchLiveAttachments(),
      ]);

      const resolvedCard = freshCard || card;
      const nextState = inspectCardTranslationState(resolvedCard as any, targetLang, freshAttachments);

      return res.json({
        finished: nextState.remaining === 0,
        remaining: nextState.remaining,
        translated: translatedMap.size,
        card: {
          title_translations: resolvedCard.title_translations || null,
          body_translations: resolvedCard.body_translations || null,
          checklist_translations: resolvedCard.checklist_translations || null,
        },
        attachments: toAttachmentPayload(freshAttachments),
      });
    } catch (err: any) {
      console.error('API /api/translate-card error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  // API Endpoint: POST /api/translate-comments
  app.post('/api/translate-comments', async (req, res) => {
    let reqLang: ServerLang = 'en';
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;
      const { user, supabase } = auth;

      reqLang = await getUserLang(user.id);

      const { room_id, comment_ids, target } = req.body || {};
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      if (
        typeof room_id !== 'string' ||
        !uuidRegex.test(room_id.trim()) ||
        !Array.isArray(comment_ids) ||
        (target !== 'en' && target !== 'ru')
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.translate_invalid_params') });
      }

      const cleanRoomId = room_id.trim();
      const targetLang: ServerLang = target;
      const cleanCommentIds = Array.from(
        new Set(
          comment_ids
            .filter((id): id is string => typeof id === 'string' && uuidRegex.test(id.trim()))
            .map((id) => id.trim())
        )
      );

      const { data: hasAccess, error: accessErr } = await supabase.rpc('user_has_room_access', {
        target_room_id: cleanRoomId,
        uid: user.id,
      });
      if (accessErr || !hasAccess) {
        return res.status(403).json({ error: st(reqLang, 'error.forbidden_room') });
      }

      if (cleanCommentIds.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          translations: {},
        });
      }

      const { data: rows, error: rowsErr } = await supabase
        .from('room_comments')
        .select('id, body, body_translations')
        .eq('room_id', cleanRoomId)
        .is('deleted_at', null)
        .in('id', cleanCommentIds);

      if (rowsErr) {
        console.error('Error reading room_comments for translation:', rowsErr);
        return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
      }

      const rowById = new Map<string, any>();
      for (const r of rows || []) {
        if (r && r.id) rowById.set(String(r.id), r);
      }

      const candidates: Array<{
        id: string;
        body: string;
        hash: string;
        body_translations: Record<string, any>;
      }> = [];

      for (const cid of cleanCommentIds) {
        const row = rowById.get(cid);
        if (!row || typeof row.body !== 'string') continue;
        const detected = detectTextLang(row.body);
        if (detected === null || detected === targetLang) continue;
        const h = hashText(row.body);
        const existingMap =
          row.body_translations && typeof row.body_translations === 'object'
            ? row.body_translations
            : {};
        const existing = existingMap[targetLang];
        if (
          existing &&
          typeof existing === 'object' &&
          existing.h === h &&
          typeof existing.t === 'string' &&
          existing.t.trim().length > 0
        ) {
          continue;
        }
        candidates.push({
          id: String(row.id),
          body: row.body,
          hash: h,
          body_translations: existingMap,
        });
      }

      if (candidates.length === 0) {
        return res.json({
          finished: true,
          remaining: 0,
          translated: 0,
          translations: {},
        });
      }

      // Build single batch: up to 30 comments and 4000 chars total
      const batch: typeof candidates = [];
      let batchChars = 0;
      for (const cand of candidates) {
        const len = cand.body.length;
        if (batch.length >= 30 || (batch.length > 0 && batchChars + len > 4000)) {
          break;
        }
        batch.push(cand);
        batchChars += len;
      }

      const sourceByKey = new Map<string, (typeof candidates)[number]>();
      const payloadForModel = batch.map((c) => {
        sourceByKey.set(c.id, c);
        return { k: c.id, text: c.body };
      });

      const targetLangName = targetLang === 'ru' ? 'Russian' : 'English';
      const systemPrompt = `Translate each item in the input JSON array from its source language into ${targetLangName}. Keep markdown, line breaks, names, numbers, links and code unchanged. Return ONLY a valid JSON array of objects [{"k": "...", "text": "..."}] preserving exact "k" keys.`;
      const model = 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const geminiData = await geminiPost(
        endpoint,
        {
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: JSON.stringify(payloadForModel) }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        },
        'translate'
      );

      logAiUsage({
        userId: user.id,
        roomId: cleanRoomId,
        channel: 'web',
        actionType: 'translate',
        model,
        usageMetadata: geminiData?.usageMetadata,
      });

      const rawOutput = (geminiData?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

      let parsedItems: unknown = null;
      if (rawOutput) {
        const cleanedJson = rawOutput
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        try {
          parsedItems = JSON.parse(cleanedJson);
        } catch {
          parsedItems = null;
        }
      }

      const translatedMap = new Map<string, string>();
      if (Array.isArray(parsedItems)) {
        for (const item of parsedItems) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as any).k === 'string' &&
            typeof (item as any).text === 'string'
          ) {
            const k = (item as any).k;
            const translatedText = (item as any).text.trim();
            if (sourceByKey.has(k) && translatedText.length > 0) {
              translatedMap.set(k, translatedText);
            }
          }
        }
      }

      if (translatedMap.size === 0) {
        return res.status(502).json({ error: st(reqLang, 'error.failed_to_get_reply') });
      }

      const translatedIds = Array.from(translatedMap.keys());
      const { data: freshRows } = await supabase
        .from('room_comments')
        .select('id, body_translations')
        .eq('room_id', cleanRoomId)
        .in('id', translatedIds);

      const freshMapById = new Map<string, Record<string, any>>();
      for (const fr of freshRows || []) {
        if (fr && fr.id && fr.body_translations && typeof fr.body_translations === 'object') {
          freshMapById.set(String(fr.id), fr.body_translations);
        }
      }

      const resultTranslations: Record<string, { h: string; t: string }> = {};
      let savedCount = 0;

      await Promise.all(
        translatedIds.map(async (cid) => {
          const cand = sourceByKey.get(cid);
          const translatedText = translatedMap.get(cid);
          if (!cand || !translatedText) return;

          const baseMap = freshMapById.get(cid) || cand.body_translations || {};
          const entry = { h: cand.hash, t: translatedText };
          const nextTranslations = {
            ...baseMap,
            [targetLang]: entry,
          };

          const { error: saveErr } = await supabase
            .from('room_comments')
            .update({ body_translations: nextTranslations })
            .eq('id', cid)
            .eq('room_id', cleanRoomId);

          if (saveErr) {
            console.warn(`Failed to save body_translations for comment ${cid}:`, saveErr.message);
            return;
          }

          resultTranslations[cid] = entry;
          savedCount += 1;
        })
      );

      if (savedCount === 0) {
        return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
      }

      const remaining = Math.max(0, candidates.length - savedCount);
      return res.json({
        finished: remaining === 0,
        remaining,
        translated: savedCount,
        translations: resultTranslations,
      });
    } catch (err: any) {
      console.error('API /api/translate-comments error:', err);
      const isRateLimit =
        err instanceof GeminiRateLimitError ||
        err?.status === 429 ||
        err?.message?.includes('429') ||
        /RESOURCE_EXHAUSTED/i.test(err?.message || '');

      if (isRateLimit) {
        return res.status(429).json({ error: st(reqLang, 'error.rate_limit_exceeded') });
      }
      return res.status(500).json({ error: st(reqLang, 'error.translate_failed') });
    }
  });

  interface ReindexJobState {
    running: boolean;
    processed: number;
    failed: number;
    lastError: string | null;
    startedAt: number | null;
  }

  const reindexJobState: ReindexJobState = {
    running: false,
    processed: 0,
    failed: 0,
    lastError: null,
    startedAt: null,
  };

  const runBackgroundReindexJob = async (userId: string, reqLang: ServerLang): Promise<void> => {
    const MAX_DURATION_MS = 30 * 60 * 1000;
    const BATCH_PAUSE_MS = 15_000;
    const RATE_LIMIT_PAUSE_MS = 60_000;
    const MAX_CONSECUTIVE_RATE_LIMITS = 3;

    const startedAt = reindexJobState.startedAt || Date.now();
    let consecutiveRateLimits = 0;

    try {
      while (true) {
        if (Date.now() - startedAt >= MAX_DURATION_MS) {
          reindexJobState.lastError =
            reqLang === 'ru'
              ? 'Превышено время фонового досчёта (30 мин), продолжите позже'
              : 'Background refresh time limit (30 min) reached, continue later';
          break;
        }

        const res = await refreshEmbeddings({
          limit: 20,
          logContext: { userId, channel: 'web', actionType: 'embed_card' },
        });

        reindexJobState.processed += res.processed;
        reindexJobState.failed += res.failed;

        if (res.rateLimited) {
          consecutiveRateLimits++;
          if (consecutiveRateLimits >= MAX_CONSECUTIVE_RATE_LIMITS) {
            reindexJobState.lastError =
              reqLang === 'ru'
                ? 'Лимит Gemini, продолжите позже'
                : 'Gemini rate limit reached, continue later';
            break;
          }
          await sleep(RATE_LIMIT_PAUSE_MS);
          continue;
        }

        consecutiveRateLimits = 0;

        if (res.processed <= 0) {
          if (res.failed > 0 && !reindexJobState.lastError) {
            reindexJobState.lastError =
              reqLang === 'ru'
                ? 'Ошибка при расчёте эмбеддингов, продолжите позже'
                : 'Embedding calculation failed, please continue later';
          }
          break;
        }

        if (Date.now() - startedAt >= MAX_DURATION_MS) {
          reindexJobState.lastError =
            reqLang === 'ru'
              ? 'Превышено время фонового досчёта (30 мин), продолжите позже'
              : 'Background refresh time limit (30 min) reached, continue later';
          break;
        }

        await sleep(BATCH_PAUSE_MS);
      }
    } catch (jobErr: any) {
      console.error('Background reindex job error:', jobErr);
      reindexJobState.lastError = jobErr?.message || st(reqLang, 'error.admin_reindex_failed');
    } finally {
      reindexJobState.running = false;
    }
  };

  // API Endpoint: /api/admin/embedding-status (Count cards needing embedding & background job status - Owner only)
  app.post('/api/admin/embedding-status', async (req, res) => {
    try {
      const adminAuth = await requireOwnerAdmin(req, res);
      if (!adminAuth) return;

      const { supabaseAdmin } = adminAuth;
      const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
        'count_cards_needing_embedding'
      );

      if (countErr) {
        console.error('Error counting cards needing embedding:', countErr);
        return res.status(500).json({ error: countErr.message || 'Failed to count embeddings' });
      }

      const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;
      return res.json({
        remaining,
        running: reindexJobState.running,
        processed: reindexJobState.processed,
        failed: reindexJobState.failed,
        lastError: reindexJobState.lastError,
      });
    } catch (err: any) {
      console.error('Admin embedding-status error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reindex_failed') });
    }
  });

  // API Endpoint: /api/admin/reindex (Start background embedding refresh job - Owner only)
  app.post('/api/admin/reindex', async (req, res) => {
    let acquiredLock = false;
    try {
      const adminAuth = await requireOwnerAdmin(req, res);
      if (!adminAuth) return;

      const { user, supabaseAdmin, reqLang } = adminAuth;

      if (reindexJobState.running) {
        const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
          'count_cards_needing_embedding'
        );
        if (countErr) {
          console.warn('Error counting remaining cards needing embedding:', countErr);
        }
        const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;
        return res.json({
          started: false,
          running: true,
          remaining,
        });
      }

      // Reserve lock synchronously before async RPC check
      reindexJobState.running = true;
      reindexJobState.processed = 0;
      reindexJobState.failed = 0;
      reindexJobState.lastError = null;
      reindexJobState.startedAt = Date.now();
      acquiredLock = true;

      const { data: remainingData, error: countErr } = await supabaseAdmin.rpc(
        'count_cards_needing_embedding'
      );

      if (countErr) {
        console.warn('Error counting remaining cards needing embedding:', countErr);
      }

      const remaining = typeof remainingData === 'number' ? remainingData : Number(remainingData) || 0;

      void runBackgroundReindexJob(user.id, reqLang);

      return res.json({
        started: true,
        remaining,
      });
    } catch (err: any) {
      if (acquiredLock) {
        reindexJobState.running = false;
      }
      console.error('Admin reindex error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reindex_failed') });
    }
  });

  // API Endpoint: /api/admin/reset (Total system reset - Owner only)
  app.post('/api/admin/reset', async (req, res) => {
    try {
      // 1. Authenticate via Bearer session JWT token
      const authHeader = req.headers.authorization;
      if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
      }

      const token = authHeader.slice(7).trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: empty token' });
      }

      const supabaseAdmin = getSupabaseAdmin();
      const {
        data: { user },
        error: authError,
      } = await supabaseAdmin.auth.getUser(token);

      if (authError || !user || !user.id) {
        return res.status(401).json({ error: 'Unauthorized: invalid token' });
      }

      const reqLang = await getUserLang(user.id);

      // 2. Authorize: check profile role === 'owner' AND email === 'ivemaker@gmail.com'
      const { data: profile, error: profileErr } = await supabaseAdmin
        .from('profiles')
        .select('role, email')
        .eq('id', user.id)
        .maybeSingle();

      if (profileErr) {
        console.error('Error fetching admin profile:', profileErr);
        return res.status(500).json({ error: st(reqLang, 'error.admin_verify_failed') });
      }

      const userEmail = (profile?.email || user.email || '').toLowerCase().trim();
      const userRole = profile?.role;

      if (userRole !== 'owner' || userEmail !== 'ivemaker@gmail.com') {
        return res.status(403).json({
          error: st(reqLang, 'error.admin_only'),
        });
      }

      // 3. Confirm keyword
      const { confirm, keepUsageLog } = req.body || {};
      if (confirm !== 'RESET') {
        return res.status(400).json({
          error: st(reqLang, 'error.admin_reset_confirm_required'),
        });
      }

      // 4. Step 1: Storage cleaning - delete all files in attachments bucket
      const listAllBucketFiles = async (bucket: string, prefix = ''): Promise<string[]> => {
        const filePaths: string[] = [];
        try {
          const { data, error } = await supabaseAdmin.storage.from(bucket).list(prefix, {
            limit: 1000,
            offset: 0,
          });
          if (error) {
            console.warn(`Error listing storage in ${bucket}/${prefix}:`, error);
            return filePaths;
          }
          for (const item of data || []) {
            const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
            if (item.id === null || !item.metadata) {
              const nested = await listAllBucketFiles(bucket, fullPath);
              filePaths.push(...nested);
            } else {
              filePaths.push(fullPath);
            }
          }
        } catch (err) {
          console.warn(`Exception listing storage in ${bucket}/${prefix}:`, err);
        }
        return filePaths;
      };

      try {
        const rootFiles = await listAllBucketFiles('attachments', '');
        const cardsFiles = await listAllBucketFiles('attachments', 'cards');
        const chatFiles = await listAllBucketFiles('attachments', 'chat-uploads');
        const allStoragePaths = Array.from(new Set([...rootFiles, ...cardsFiles, ...chatFiles]));

        for (let i = 0; i < allStoragePaths.length; i += 100) {
          const batch = allStoragePaths.slice(i, i + 100);
          try {
            const { error: remErr } = await supabaseAdmin.storage.from('attachments').remove(batch);
            if (remErr) {
              console.warn('Batch storage removal warning:', remErr);
            }
          } catch (batchEx) {
            console.warn('Batch storage removal exception:', batchEx);
          }
        }
      } catch (storageEx) {
        console.warn('Storage cleanup error:', storageEx);
      }

      // 5. Step 2: Database RPC reset
      const { data: resetResult, error: resetErr } = await supabaseAdmin.rpc('admin_reset_all_data', {
        requesting_user_id: user.id,
        keep_usage_log: Boolean(keepUsageLog),
      });

      if (resetErr) {
        console.error('admin_reset_all_data RPC error:', resetErr);
        return res.status(500).json({ error: resetErr.message || st(reqLang, 'error.admin_reset_db_failed') });
      }

      // 6. Step 3: Delete other auth users except requesting user
      let deletedUsersCount = 0;
      try {
        let page = 1;
        const perPage = 100;
        let hasMore = true;

        while (hasMore) {
          const { data: listData, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
            page,
            perPage,
          });

          if (listErr) {
            console.warn('Error listing auth users:', listErr);
            break;
          }

          const users = listData?.users || [];
          if (users.length === 0) {
            hasMore = false;
            break;
          }

          for (const u of users) {
            if (u.id !== user.id) {
              try {
                const { error: delErr } = await supabaseAdmin.auth.admin.deleteUser(u.id);
                if (delErr) {
                  console.warn(`Error deleting auth user ${u.id}:`, delErr);
                } else {
                  deletedUsersCount++;
                }
              } catch (delEx) {
                console.warn(`Exception deleting auth user ${u.id}:`, delEx);
              }
            }
          }

          if (users.length < perPage) {
            hasMore = false;
          } else {
            page++;
          }
        }
      } catch (authCleanupEx) {
        console.warn('Exception during auth user cleanup:', authCleanupEx);
      }

      return res.json({
        ok: true,
        deletedUsers: deletedUsersCount,
        newRootId: resetResult?.new_root_id || null,
      });
    } catch (err: any) {
      console.error('Admin reset server error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: err.message || st(errLang, 'error.admin_reset_failed') });
    }
  });

  const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
  const MAX_GIF_AVATAR_BYTES = 3 * 1024 * 1024;

  const extractSingleAvatarStoragePath = (
    rawUrl: string | null | undefined,
    uid: string
  ): string | null => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const cleanUrl = rawUrl.split('#')[0].split('?')[0];
    const prefixMarker = `/attachments/avatars/${uid}/`;
    const idx = cleanUrl.indexOf(prefixMarker);
    if (idx === -1) return null;
    const rawRel = cleanUrl.slice(idx + '/attachments/'.length);
    try {
      const decoded = decodeURIComponent(rawRel);
      if (
        !decoded.startsWith(`avatars/${uid}/`) ||
        decoded.includes('..') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        return null;
      }
      return decoded;
    } catch {
      return null;
    }
  };

  const extractAvatarStoragePaths = (
    avatarUrl: string | null | undefined,
    uid: string
  ): string[] => {
    if (!avatarUrl || typeof avatarUrl !== 'string') return [];
    const paths = new Set<string>();
    const mainPath = extractSingleAvatarStoragePath(avatarUrl, uid);
    if (mainPath) paths.add(mainPath);

    const hashIdx = avatarUrl.indexOf('#');
    if (hashIdx !== -1) {
      const params = new URLSearchParams(avatarUrl.slice(hashIdx + 1));
      const stillParam = params.get('still');
      if (stillParam) {
        const stillPath = extractSingleAvatarStoragePath(stillParam, uid);
        if (stillPath) paths.add(stillPath);
      }
    }
    return Array.from(paths);
  };

  const parseAvatarImageBuffer = (
    input: unknown,
    expectedKind: 'jpeg' | 'gif',
    maxBytes: number,
    reqLang: 'ru' | 'en'
  ): { buffer: Buffer } | { status: number; error: string } => {
    if (typeof input !== 'string' || !input.trim()) {
      return {
        status: 400,
        error: st(
          reqLang,
          expectedKind === 'gif' ? 'error.avatar_base64_required' : 'error.avatar_still_required'
        ),
      };
    }

    const trimmedInput = input.trim();
    let cleanBase64 = trimmedInput;
    const dataUrlMatch = trimmedInput.match(/^data:([^;]+);base64,(.*)$/is);
    if (dataUrlMatch) {
      const mime = dataUrlMatch[1].toLowerCase().trim();
      const validMime =
        expectedKind === 'gif'
          ? mime === 'image/gif'
          : mime === 'image/jpeg' || mime === 'image/jpg';
      if (!validMime) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
      cleanBase64 = dataUrlMatch[2];
    } else if (trimmedInput.startsWith('data:')) {
      return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
    }

    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length > maxBytes) {
      return {
        status: 413,
        error: st(
          reqLang,
          expectedKind === 'gif' ? 'error.avatar_gif_too_large_3mb' : 'error.avatar_too_large_2mb'
        ),
      };
    }

    if (expectedKind === 'gif') {
      if (buffer.length < 14) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
      const header = buffer.subarray(0, 6).toString('ascii');
      if (header !== 'GIF87a' && header !== 'GIF89a') {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
    } else {
      if (buffer.length < 10 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
        return { status: 400, error: st(reqLang, 'error.avatar_invalid_format') };
      }
    }

    return { buffer };
  };

  app.post('/api/profile/avatar', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);
      const { imageBase64, stillBase64, kind, crop } = req.body || {};

      const avatarKind = kind === undefined ? 'jpeg' : kind;
      if (avatarKind !== 'jpeg' && avatarKind !== 'gif') {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_format') });
      }

      if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_base64_required') });
      }

      if (avatarKind === 'jpeg') {
        const parsedJpeg = parseAvatarImageBuffer(imageBase64, 'jpeg', MAX_AVATAR_BYTES, reqLang);
        if ('error' in parsedJpeg) {
          return res.status(parsedJpeg.status).json({ error: parsedJpeg.error });
        }

        const { data: prevProfile } = await supabase
          .from('profiles')
          .select('avatar_url')
          .eq('id', user.id)
          .maybeSingle();

        const storagePath = `avatars/${user.id}/${Date.now()}.jpg`;
        const { error: uploadErr } = await supabase.storage
          .from('attachments')
          .upload(storagePath, parsedJpeg.buffer, {
            contentType: 'image/jpeg',
            upsert: true,
          });

        if (uploadErr) {
          console.error('Avatar storage upload error:', uploadErr);
          return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
        }

        const { data: urlData } = supabase.storage.from('attachments').getPublicUrl(storagePath);
        const publicUrl = urlData?.publicUrl;
        if (!publicUrl) {
          await supabase.storage.from('attachments').remove([storagePath]).catch(() => {});
          return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
        }

        const { error: updErr } = await supabase
          .from('profiles')
          .update({ avatar_url: publicUrl })
          .eq('id', user.id);

        if (updErr) {
          console.error('Avatar profile update error:', updErr);
          await supabase.storage.from('attachments').remove([storagePath]).catch(() => {});
          return res.status(500).json({ error: st(reqLang, 'error.avatar_update_failed') });
        }

        const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id).filter(
          (p) => p !== storagePath
        );
        if (oldPaths.length > 0) {
          await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
        }

        return res.json({ avatar_url: publicUrl });
      }

      // GIF avatar flow: validate GIF <= 3 MB, still JPEG <= 2 MB, and normalized crop { x, y, size }
      const parsedGif = parseAvatarImageBuffer(imageBase64, 'gif', MAX_GIF_AVATAR_BYTES, reqLang);
      if ('error' in parsedGif) {
        return res.status(parsedGif.status).json({ error: parsedGif.error });
      }

      const parsedStill = parseAvatarImageBuffer(stillBase64, 'jpeg', MAX_AVATAR_BYTES, reqLang);
      if ('error' in parsedStill) {
        return res.status(parsedStill.status).json({ error: parsedStill.error });
      }

      if (!crop || typeof crop !== 'object') {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_crop') });
      }
      const rawX = Number((crop as any).x);
      const rawY = Number((crop as any).y);
      const rawSize = Number((crop as any).size);
      if (
        !Number.isFinite(rawX) ||
        !Number.isFinite(rawY) ||
        !Number.isFinite(rawSize) ||
        rawX < 0 ||
        rawX > 1 ||
        rawY < 0 ||
        rawY > 1 ||
        rawSize <= 0 ||
        rawSize > 1
      ) {
        return res.status(400).json({ error: st(reqLang, 'error.avatar_invalid_crop') });
      }
      const round4 = (n: number) => Math.round(n * 10000) / 10000;
      const cx = round4(rawX);
      const cy = round4(rawY);
      const csize = round4(rawSize);

      const { data: prevProfile } = await supabase
        .from('profiles')
        .select('avatar_url')
        .eq('id', user.id)
        .maybeSingle();

      const ts = Date.now();
      const gifPath = `avatars/${user.id}/${ts}.gif`;
      const stillPath = `avatars/${user.id}/${ts}_still.jpg`;

      const [gifUpload, stillUpload] = await Promise.all([
        supabase.storage.from('attachments').upload(gifPath, parsedGif.buffer, {
          contentType: 'image/gif',
          upsert: true,
        }),
        supabase.storage.from('attachments').upload(stillPath, parsedStill.buffer, {
          contentType: 'image/jpeg',
          upsert: true,
        }),
      ]);

      if (gifUpload.error || stillUpload.error) {
        console.error('GIF avatar storage upload error:', gifUpload.error || stillUpload.error);
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
      }

      const { data: gifUrlData } = supabase.storage.from('attachments').getPublicUrl(gifPath);
      const { data: stillUrlData } = supabase.storage.from('attachments').getPublicUrl(stillPath);
      const gifPublicUrl = gifUrlData?.publicUrl;
      const stillPublicUrl = stillUrlData?.publicUrl;

      if (!gifPublicUrl || !stillPublicUrl) {
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_upload_failed') });
      }

      const finalAvatarUrl = `${gifPublicUrl}#crop=${cx},${cy},${csize}&still=${encodeURIComponent(
        stillPublicUrl
      )}`;

      const { error: updErr } = await supabase
        .from('profiles')
        .update({ avatar_url: finalAvatarUrl })
        .eq('id', user.id);

      if (updErr) {
        console.error('GIF avatar profile update error:', updErr);
        await supabase.storage.from('attachments').remove([gifPath, stillPath]).catch(() => {});
        return res.status(500).json({ error: st(reqLang, 'error.avatar_update_failed') });
      }

      const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id).filter(
        (p) => p !== gifPath && p !== stillPath
      );
      if (oldPaths.length > 0) {
        await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
      }

      return res.json({ avatar_url: finalAvatarUrl });
    } catch (err: any) {
      console.error('POST /api/profile/avatar error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: st(errLang, 'error.avatar_upload_failed') });
    }
  });

  app.delete('/api/profile/avatar', async (req, res) => {
    try {
      const auth = await requireUser(req, res);
      if (!auth) return;

      const { user, supabase } = auth;
      const reqLang = await getUserLang(user.id);

      const { data: prevProfile } = await supabase
        .from('profiles')
        .select('avatar_url')
        .eq('id', user.id)
        .maybeSingle();

      const { error: updErr } = await supabase
        .from('profiles')
        .update({ avatar_url: null })
        .eq('id', user.id);

      if (updErr) {
        console.error('Avatar profile delete update error:', updErr);
        return res.status(500).json({ error: st(reqLang, 'error.avatar_delete_failed') });
      }

      const oldPaths = extractAvatarStoragePaths(prevProfile?.avatar_url, user.id);
      if (oldPaths.length > 0) {
        await supabase.storage.from('attachments').remove(oldPaths).catch(() => {});
      }

      return res.json({ ok: true, avatar_url: null });
    } catch (err: any) {
      console.error('DELETE /api/profile/avatar error:', err);
      const errLang = await getUserLang((req as any).user?.id);
      return res.status(500).json({ error: st(errLang, 'error.avatar_delete_failed') });
    }
  });

  // Telegram Bot API routes (Stage 0, step 0.2 / 0.3)
  app.use(createTelegramRouter());

  // Vite middleware for development (bind port 3000 immediately while Vite initializes)
  if (process.env.NODE_ENV !== 'production') {
    let resolvedViteServer: ViteDevServer | null = null;
    let resolvedViteMiddlewares: express.RequestHandler | null = null;
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        ...(process.env.DISABLE_HMR === 'true' ? { hmr: false, watch: null } : {}),
      },
      appType: 'spa',
    })
      .then((vite) => {
        resolvedViteServer = vite;
        resolvedViteMiddlewares = vite.middlewares as unknown as express.RequestHandler;
        return vite;
      })
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        throw err;
      });

    app.use(async (req, res, next) => {
      const reqPath = req.path || '/';
      const isHtmlRoute =
        req.method === 'GET' &&
        !reqPath.startsWith('/api/') &&
        !reqPath.startsWith('/@') &&
        !reqPath.startsWith('/src/') &&
        !reqPath.startsWith('/node_modules/') &&
        !reqPath.startsWith('/assets/') &&
        !reqPath.startsWith('/__') &&
        !path.extname(reqPath);

      if (!isHtmlRoute) {
        return next();
      }

      try {
        const vite = resolvedViteServer || (await vitePromise);
        const rawHtml = await fs.promises.readFile(path.join(process.cwd(), 'index.html'), 'utf-8');
        const transformedHtml = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const meta = await resolveMetaTagsForRequest(req, getSupabaseAdminSafe);
        const finalHtml = injectMetaTagsIntoHtml(transformedHtml, meta);
        res.status(200).set({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.end(finalHtml);
      } catch (err) {
        return next(err);
      }
    });

    app.use((req, res, next) => {
      if (resolvedViteMiddlewares) {
        return resolvedViteMiddlewares(req, res, next);
      }
      vitePromise
        .then((vite) => (vite.middlewares as unknown as express.RequestHandler)(req, res, next))
        .catch(next);
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const prodIndexPath = path.join(distPath, 'index.html');
    let cachedProdIndexHtml: string | null = null;

    app.use(express.static(distPath, { index: false }));
    app.get('*', async (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        return next();
      }
      try {
        if (cachedProdIndexHtml === null) {
          cachedProdIndexHtml = await fs.promises.readFile(prodIndexPath, 'utf-8');
        }
        const meta = await resolveMetaTagsForRequest(req, getSupabaseAdminSafe);
        const finalHtml = injectMetaTagsIntoHtml(cachedProdIndexHtml, meta);
        res.status(200).set({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        return res.send(finalHtml);
      } catch (err) {
        return next(err);
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SimpleTeam server running on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SimpleTeam server:', err);
  process.exit(1);
});
