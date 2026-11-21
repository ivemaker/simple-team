import { TableSnapshot } from './utils/tableSnapshot';

export interface Room {
  id: string;
  parent_card_id: string | null;
  title: string | null;
  owner_id?: string | null;
  created_by?: string | null;
  created_at?: string;
}

export interface RoomAccess {
  id: string;
  room_id: string;
  user_id: string;
  role?: 'editor' | 'viewer' | string | null;
  granted_by?: string | null;
  pos_x: number | null;
  pos_y: number | null;
  created_at?: string;
  shared_room_title?: string | null;
}

export interface RoomMemberInfo {
  room_id: string;
  user_id: string;
  email: string | null;
  is_owner: boolean;
  role?: 'owner' | 'editor' | 'viewer' | null;
}

export interface SharedPinCard extends Card {
  room_access_id: string;
  target_room_id: string;
  source_card_id?: string | null;
  access_role?: 'editor' | 'viewer';
  isNewlyPlaced?: boolean;
}

export type CardType = 'note' | 'task' | 'sticker';
export type StickerLayout = 'free' | 'column';
export type TaskStatus = 'todo' | 'doing' | 'done';

export interface Profile {
  id: string;
  email: string | null;
  name?: string | null;
  avatar_url?: string | null;
  created_at?: string;
}

export interface CardAttachment {
  id: string;
  card_id?: string;
  name: string;
  url: string;
  storagePath?: string | null;
  type: string;
  size?: number;
  description?: string | null;
  description_translations?: Record<string, string> | null;
  table_snapshot?: TableSnapshot | null;
  snapshot_at?: string | null;
  is_processing?: boolean;
  createdAt?: string;
  createdNewCard?: boolean;
  targetRoomId?: string;
}

export interface RoomPreviewMediaItem {
  cardId: string;
  title: string;
  url: string;
  contentType: string;
  filename: string;
}

export interface RoomPreview {
  roomId: string;
  totalCount: number;
  mediaItems: RoomPreviewMediaItem[];
}

export interface ChecklistItem {
  id: string;
  card_id?: string;
  text: string;
  done: boolean;
  is_task?: boolean;
  hidden?: boolean;
  assignee_id?: string | null;
  start_at?: string | null;
  due_at?: string | null;
  has_start_time?: boolean;
  has_due_time?: boolean;
  status?: TaskStatus | null;
  _clientId?: string;
}

export interface ChecklistGroup {
  id: string;
  title: string;
  items: ChecklistItem[];
  sticker_id?: string | null;
}

export interface SerializedChecklistItem {
  id: string;
  card_id?: string | null;
}

export interface SerializedChecklistGroup {
  id: string;
  title: string;
  sticker_id?: string | null;
  items: SerializedChecklistItem[];
}

export interface Label {
  id: string;
  owner_id?: string | null;
  name: string;
  color: string;
  sort_order?: number;
  created_at?: string;
}

export interface AppKnowledge {
  id: string;
  section: string;
  content: string;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

export interface HashedTranslation {
  h: string;
  t: string;
}

export type HashedTranslationsMap = Partial<Record<'en' | 'ru', HashedTranslation>>;

export type ChecklistTranslationsMap = Partial<Record<'en' | 'ru', Record<string, HashedTranslation>>>;

export interface Card {
  id: string;
  room_id: string;
  child_room_id?: string | null;
  title: string;
  title_translations?: HashedTranslationsMap | null;
  body: string;
  body_translations?: Record<string, string> | null;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  type?: CardType;
  status?: TaskStatus | null;
  assignee_id?: string | null;
  assignee_email?: string | null;
  start_at?: string | null;
  due_at?: string | null;
  has_start_time?: boolean;
  has_due_time?: boolean;
  effective_due?: string | null;
  checklist?: ChecklistGroup[] | ChecklistItem[] | SerializedChecklistGroup[] | null;
  checklist_translations?: ChecklistTranslationsMap | null;
  checklist_parent_id?: string | null;
  label_id?: string | null;
  labels?: { name: string; color?: string } | null;
  auto_height?: boolean;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  media?: CardAttachment | null;
  attachments?: CardAttachment[];
  body_processing?: boolean;
  body_is_auto?: boolean | null;
  coverDisabled?: boolean;
  assignees?: Profile[];
  sticker_id?: string | null;
  sticker_color?: string | null;
  sticker_opacity?: number | null;
  sticker_layout?: StickerLayout | null;
  sticker_locked?: boolean;
}

export interface BreadcrumbItem {
  roomId: string;
  title: string;
  parentCardId: string | null;
  isShared?: boolean;
}

export interface CanvasTransform {
  x: number;
  y: number;
  scale: number;
}

export interface AgentMessage {
  id?: string;
  room_id: string;
  user_id?: string | null;
  role: 'user' | 'assistant';
  content: string;
  created_at?: string;
  attachment_url?: string | null;
  attachment_content_type?: string | null;
  attachment_description?: string | null;
  translations?: Record<string, string> | null;
  usedCardIds?: string[];
  usedMemoryChunkLabels?: string[];
  usedCardsInfo?: Array<{ id: string; title: string; roomId: string }>;
  pendingFlyToCardIds?: string[];
}

export interface MemoryChunk {
  id: string;
  room_id: string;
  level: number;
  summary: string;
  summary_translations?: Record<string, string> | null;
  child_ids: string[];
  covers_from?: string | null;
  covers_until?: string | null;
  is_top: boolean;
  created_at?: string;
}

