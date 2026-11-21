// Explicit card table columns excluding embedding (768-d vector) for client queries
export const CARD_COLUMNS =
  'id, room_id, child_room_id, title, title_translations, body, body_translations, body_processing, body_is_auto, pos_x, pos_y, width, height, auto_height, type, status, assignee_id, start_at, due_at, has_start_time, has_due_time, checklist, checklist_translations, checklist_parent_id, label_id, sticker_id, sticker_color, sticker_opacity, sticker_layout, sticker_locked, created_by, created_at, updated_at, deleted_at' as const;

export const CARD_COLUMNS_WITH_LABEL =
  'id, room_id, child_room_id, title, title_translations, body, body_translations, body_processing, body_is_auto, pos_x, pos_y, width, height, auto_height, type, status, assignee_id, start_at, due_at, has_start_time, has_due_time, checklist, checklist_translations, checklist_parent_id, label_id, sticker_id, sticker_color, sticker_opacity, sticker_layout, sticker_locked, created_by, created_at, updated_at, deleted_at, labels:label_id(name, color)' as const;
