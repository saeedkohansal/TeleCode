import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  assertSendable,
  attachmentsFromMessage,
  buildAttachmentPrompt,
  extensionForMime,
  formatBytes,
  inputKind,
  isInside,
  mediaKind,
  numberedFileName,
  safeFileName,
} from '../src/files.js';

const workspace = path.resolve('C:/work/project');

test('safeFileName keeps the original name and only fixes Windows constraints', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('a b:c?.txt'), 'a b_c_.txt');
  assert.equal(safeFileName('report.txt. '), 'report.txt');
  assert.equal(safeFileName('', 'file'), 'file');
  assert.equal(safeFileName('CON.txt'), '_CON.txt');
  assert.equal(safeFileName('..\\..\\windows.ini'), 'windows.ini');
  assert.equal(safeFileName('summary café.pdf'), 'summary café.pdf');
  assert.equal(safeFileName('🎉 party (1).png'), '🎉 party (1).png');
  assert.equal(safeFileName('résumé final.docx'), 'résumé final.docx');
});

test('numberedFileName leaves the first copy untouched', () => {
  assert.equal(numberedFileName('report.pdf', 1), 'report.pdf');
  assert.equal(numberedFileName('report.pdf', 2), 'report (2).pdf');
  assert.equal(numberedFileName('archive.tar.gz', 3), 'archive.tar (3).gz');
  assert.equal(numberedFileName('photo', 2), 'photo (2)');
});

test('extensionForMime names attachments Telegram sends without a filename', () => {
  assert.equal(extensionForMime('application/pdf'), 'pdf');
  assert.equal(extensionForMime('audio/ogg'), 'ogg');
  assert.equal(extensionForMime('audio/mpeg; charset=binary'), 'mp3');
  assert.equal(extensionForMime('video/quicktime'), 'mov');
  assert.equal(extensionForMime('application/octet-stream', 'bin'), 'bin');
});

test('isInside accepts descendants and the root, rejects siblings', () => {
  assert.equal(isInside(workspace, path.join(workspace, 'src', 'a.js')), true);
  assert.equal(isInside(workspace, workspace), true);
  assert.equal(isInside(workspace, path.resolve('C:/work/other/a.js')), false);
  assert.equal(isInside(workspace, 'C:/Windows/System32/config'), false);
});

test('assertSendable blocks secrets, runtime state and outside paths', () => {
  assert.equal(assertSendable(workspace, 'src/bridge.js'), path.join(workspace, 'src', 'bridge.js'));
  assert.throws(() => assertSendable(workspace, '.env'), /\.env/);
  assert.throws(() => assertSendable(workspace, '.env.local'), /\.env/);
  assert.throws(() => assertSendable(workspace, '.state/transcript.jsonl'), /\.state/);
  assert.throws(() => assertSendable(workspace, '../outside.txt'), /outside/);
  if (process.platform === 'win32') {
    assert.throws(() => assertSendable(workspace, 'C:/Windows/win.ini'), /outside/);
  }
});

test('attachmentsFromMessage picks the largest photo and original filenames', () => {
  const document = attachmentsFromMessage({
    message_id: 7,
    document: { file_id: 'f1', file_name: 'report.pdf', file_size: 10, mime_type: 'application/pdf' },
  });
  assert.deepEqual(document, [
    { fileId: 'f1', name: 'report.pdf', size: 10, mime: 'application/pdf' },
  ]);

  const photo = attachmentsFromMessage({
    message_id: 8,
    photo: [
      { file_id: 'small', file_size: 1 },
      { file_id: 'large', file_size: 2 },
    ],
  });
  assert.equal(photo.length, 1);
  assert.equal(photo[0].fileId, 'large');
  assert.equal(photo[0].name, 'photo_8.jpg');

  const voice = attachmentsFromMessage({
    message_id: 9,
    voice: { file_id: 'v1', file_size: 3, mime_type: 'audio/ogg' },
  });
  assert.equal(voice[0].name, 'voice_9.ogg');

  const unnamedDocument = attachmentsFromMessage({
    message_id: 10,
    document: { file_id: 'f2', file_size: 4, mime_type: 'application/pdf' },
  });
  assert.equal(unnamedDocument[0].name, 'document_10.pdf');

  const unnamedAudio = attachmentsFromMessage({
    message_id: 11,
    audio: { file_id: 'a1', file_size: 5, mime_type: 'audio/mpeg' },
  });
  assert.equal(unnamedAudio[0].name, 'audio_11.mp3');

  const unicodeDocument = attachmentsFromMessage({
    message_id: 12,
    document: { file_id: 'f3', file_name: 'summary café.pdf', file_size: 6 },
  });
  assert.equal(unicodeDocument[0].name, 'summary café.pdf');
});

test('mediaKind identifies previewable attachments', () => {
  assert.equal(mediaKind('image/jpeg', 'photo.jpg'), 'image');
  assert.equal(mediaKind('audio/ogg', 'voice.ogg'), 'audio');
  assert.equal(mediaKind('video/mp4', 'clip.mp4'), 'video');
  assert.equal(mediaKind('', 'clip.MOV'), 'video');
  assert.equal(mediaKind('application/pdf', 'report.pdf'), null);
});

test('buildAttachmentPrompt keeps the caption and lists every saved path', () => {
  const prompt = buildAttachmentPrompt('summarize this', [
    { path: 'C:/work/project/.state/uploads/a.pdf' },
    { path: 'C:/work/project/.state/uploads/b.png' },
  ]);
  assert.match(prompt, /^summarize this/);
  assert.match(prompt, /\[Attached file: C:\/work\/project\/\.state\/uploads\/a\.pdf\]/);
  assert.match(prompt, /\[Attached file: C:\/work\/project\/\.state\/uploads\/b\.png\]/);

  const noCaption = buildAttachmentPrompt('', [{ path: '/tmp/x' }]);
  assert.match(noCaption, /^Please inspect the attached file\(s\)\./);
});

test('inputKind maps attachments to model capability keys', () => {
  assert.equal(inputKind('image/jpeg', 'photo_1.jpg'), 'image');
  assert.equal(inputKind('audio/ogg', 'voice_1.ogg'), 'audio');
  assert.equal(inputKind('video/mp4', 'clip.mp4'), 'video');
  assert.equal(inputKind('application/pdf', 'report.pdf'), 'pdf');
  assert.equal(inputKind('application/octet-stream', 'report.pdf'), 'pdf');
  assert.equal(inputKind('text/plain', 'notes.txt'), null);
});

test('formatBytes is readable', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});
