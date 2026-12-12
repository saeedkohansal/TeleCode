import path from 'node:path';

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const SECRET_FILE = /^\.env(\.|$)/i;

/**
 * Keep the original filename as sent by the user. Only characters that Windows
 * cannot store are replaced, plus reserved device names; Unicode, spaces and
 * emoji survive unchanged. The extension is preserved when the name is capped.
 */
export function safeFileName(name, fallback = 'file') {
  let base = String(name ?? '').replace(/[\\/]+/g, '/');
  base = base.slice(base.lastIndexOf('/') + 1);
  base = base.replace(ILLEGAL, '_');
  base = base.replace(/[. ]+$/g, '');
  if (!base) return fallback;
  if (RESERVED.test(base)) base = `_${base}`;
  if (base.length > 150) {
    const extension = path.extname(base);
    const room = Math.max(1, 150 - extension.length);
    base = base.slice(0, base.length - extension.length).slice(0, room) + extension;
  }
  return base || fallback;
}

/**
 * `report.pdf` -> `report (2).pdf`. Used only when a different file with the
 * same name already exists, so a normal upload never gets a prefix or suffix.
 */
export function numberedFileName(name, index) {
  if (!Number.isInteger(index) || index <= 1) return name;
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  return `${stem} (${index})${extension}`;
}

const MIME_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/flac': 'flac',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'text/plain': 'txt',
};

/** Extension for attachments Telegram sends without a filename. */
export function extensionForMime(mime, fallback = 'bin') {
  const type = String(mime ?? '').toLowerCase().split(';')[0].trim();
  return MIME_EXTENSIONS[type] || fallback;
}

const MEDIA_EXTENSIONS = {
  image: new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif']),
  audio: new Set(['mp3', 'ogg', 'oga', 'm4a', 'wav', 'flac', 'aac', 'opus']),
  video: new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi']),
};

/**
 * Classify a file for inline preview in the web panel. Returns 'image',
 * 'audio', 'video' or null for documents that should stay download-only.
 */
export function mediaKind(mime, name = '') {
  const type = String(mime ?? '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';

  const extension = path.extname(String(name)).slice(1).toLowerCase();
  for (const [kind, extensions] of Object.entries(MEDIA_EXTENSIONS)) {
    if (extensions.has(extension)) return kind;
  }
  return null;
}

/**
 * The model capability key an attachment needs, e.g. `image` or `pdf`.
 * Used to warn before a task when the active model cannot read that input.
 */
export function inputKind(mime, name = '') {
  const type = String(mime ?? '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type === 'application/pdf') return 'pdf';
  const extension = path.extname(String(name)).slice(1).toLowerCase();
  if (extension === 'pdf') return 'pdf';
  const kind = mediaKind(type, name);
  return kind;
}

export function isMediaFileName(name) {
  return mediaKind('', name) !== null;
}

export function isInside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Resolve a path the user asked to send and refuse anything that could leak
 * secrets or internal runtime state.
 */
export function assertSendable(workspace, requested) {
  const resolved = path.resolve(workspace, String(requested ?? '').trim());
  if (!isInside(workspace, resolved)) {
    throw new Error('Path is outside the workspace.');
  }

  const relative = path.relative(workspace, resolved).split(path.sep).join('/').toLowerCase();
  const base = path.basename(resolved).toLowerCase();

  if (SECRET_FILE.test(base) || relative === '.env' || relative.startsWith('.env.')) {
    throw new Error('Refusing to send .env secrets.');
  }
  if (relative === '.state' || relative.startsWith('.state/')) {
    throw new Error('Refusing to send .state runtime data.');
  }
  if (relative === '.git' || relative.startsWith('.git/')) {
    throw new Error('Refusing to send .git data.');
  }
  return resolved;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '?';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * Turn a Telegram message into a list of downloadable attachments. Photos use
 * the largest available size; everything else uses its original filename.
 */
export function attachmentsFromMessage(message) {
  const list = [];
  const id = message?.message_id;

  if (message?.document) {
    list.push({
      fileId: message.document.file_id,
      name:
        message.document.file_name ||
        `document_${id}.${extensionForMime(message.document.mime_type)}`,
      size: message.document.file_size,
      mime: message.document.mime_type,
    });
  }
  if (Array.isArray(message?.photo) && message.photo.length) {
    const photo = message.photo[message.photo.length - 1];
    list.push({
      fileId: photo.file_id,
      name: `photo_${id}.jpg`,
      size: photo.file_size,
      mime: 'image/jpeg',
    });
  }
  if (message?.voice) {
    list.push({
      fileId: message.voice.file_id,
      name: `voice_${id}.${message.voice.mime_type?.includes('ogg') ? 'ogg' : 'oga'}`,
      size: message.voice.file_size,
      mime: message.voice.mime_type,
    });
  }
  if (message?.audio) {
    list.push({
      fileId: message.audio.file_id,
      name:
        message.audio.file_name ||
        `audio_${id}.${extensionForMime(message.audio.mime_type, 'mp3')}`,
      size: message.audio.file_size,
      mime: message.audio.mime_type,
    });
  }
  if (message?.video) {
    list.push({
      fileId: message.video.file_id,
      name:
        message.video.file_name ||
        `video_${id}.${extensionForMime(message.video.mime_type, 'mp4')}`,
      size: message.video.file_size,
      mime: message.video.mime_type,
    });
  }
  if (message?.video_note) {
    list.push({
      fileId: message.video_note.file_id,
      name: `video_note_${id}.${extensionForMime('video/mp4', 'mp4')}`,
      size: message.video_note.file_size,
      mime: 'video/mp4',
    });
  }
  if (message?.animation) {
    list.push({
      fileId: message.animation.file_id,
      name:
        message.animation.file_name ||
        `animation_${id}.${extensionForMime(message.animation.mime_type, 'mp4')}`,
      size: message.animation.file_size,
      mime: message.animation.mime_type,
    });
  }

  return list;
}

export function buildAttachmentPrompt(caption, saved) {
  const lines = [];
  const text = String(caption ?? '').trim();
  if (text) lines.push(text);
  else lines.push('Please inspect the attached file(s).');
  for (const file of saved) lines.push(`[Attached file: ${file.path}]`);
  return lines.join('\n');
}
