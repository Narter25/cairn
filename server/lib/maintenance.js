// Housekeeping: remove uploads that were never attached to a message (abandoned drafts).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import * as chats from './chats.js';
import * as files from './files.js';

export async function gcUploads({ olderThanMs = 24 * 3600_000 } = {}) {
  const root = path.join(cfg.dataDir, 'uploads');
  let removed = 0;
  let users;
  try { users = (await fsp.readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name); } catch { return 0; }
  for (const uid of users) {
    const referenced = new Set();
    for (const c of chats.listChats(uid)) for (const m of chats.chatDoc(uid, c.id).data.messages) for (const a of m.attachments || []) referenced.add(a.id);
    let names;
    try { names = await fsp.readdir(path.join(root, uid)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      const id = n.slice(0, -5);
      if (referenced.has(id)) continue;
      try {
        const st = await fsp.stat(path.join(root, uid, n));
        if (Date.now() - st.mtimeMs < olderThanMs) continue;
        await files.removeFile(uid, id);
        removed++;
      } catch { /* ignore */ }
    }
  }
  return removed;
}
void fs;
