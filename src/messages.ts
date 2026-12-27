/** What the bot receives and says, in its own words rather than WhatsApp's. */

export type Incoming = {
  id: string;
  from: string;
  /** The message this one replies to, if any. */
  replyTo?: string | undefined;
} & (
  | { type: 'text'; text: string }
  | {
      type: 'file';
      kind: 'document' | 'photo';
      mediaId: string;
      mimeType: string;
      name?: string | undefined;
      caption?: string | undefined;
    }
  | { type: 'choice'; choiceId: string }
  | { type: 'unsupported' }
);

export type Choice = { id: string; title: string; description?: string };

export type FileContent = { name: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> };

export type Reply =
  | { type: 'text'; text: string }
  /** A list to pick from. `button` is the label that opens it. */
  | { type: 'choices'; text: string; choices: Choice[]; button?: string }
  /** A button that types `draft` into the person's message box, without sending it. */
  | { type: 'draft'; text: string; draft: string }
  | { type: 'file'; kind: 'document' | 'photo'; file: FileContent; link: string };

/** The chat app the bot talks through. WhatsApp in real use, a fake in tests. */
export type Chat = {
  download(mediaId: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Sends a reply and returns its message id. */
  send(to: string, reply: Reply): Promise<string>;
};

/**
 * Where files are kept. Google Drive in real use, a local folder on your laptop.
 * People can delete files there without telling Sorta, so changing a file that is
 * gone does nothing, instead of failing.
 */
export type FileStore = {
  /** The id of a category's folder, if it exists. The path is like ['Home', 'Repairs']. */
  findFolder(path: string[]): Promise<string | undefined>;
  /** Finds or creates a folder. Two calls at once could create it twice, so take turns. */
  makeFolder(path: string[]): Promise<string>;
  /** Works for both files and folders. */
  rename(id: string, name: string): Promise<void>;
  save(folderId: string, file: FileContent): Promise<string>;
  move(fileId: string, folderId: string): Promise<void>;
  /** Works for both files and folders. */
  remove(id: string): Promise<void>;
  /** False if the file was deleted, or is in the trash. */
  exists(fileId: string): Promise<boolean>;
  read(fileId: string): Promise<Uint8Array<ArrayBuffer>>;
  link(fileId: string): string;
};
