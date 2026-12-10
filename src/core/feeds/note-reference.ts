import { XHSError } from '../../shared/errors';

export const NOTE_ID = /^[a-f0-9]{24}$/i;

export interface NoteReferenceInput {
  feedId?: string;
  noteUrl?: string;
  xsecToken?: string;
}

export interface NoteReference {
  feedId: string;
  xsecToken?: string;
  xsecSource?: string;
}

function invalid(message: string): never {
  throw new XHSError(message, 'InvalidNoteReference');
}

export function parseNoteReference({
  feedId,
  noteUrl,
  xsecToken,
}: NoteReferenceInput): NoteReference {
  if (
    [feedId, noteUrl, xsecToken].some((value) => value !== undefined && typeof value !== 'string')
  ) {
    invalid('Note ID, URL and token must be strings');
  }
  if (noteUrl === undefined) {
    if (feedId && xsecToken) return { feedId, xsecToken };
    if (!feedId || !NOTE_ID.test(feedId))
      invalid('Provide a valid note ID or a complete Xiaohongshu note URL');
    return { feedId };
  }

  let url: URL;
  try {
    url = new URL(noteUrl);
  } catch {
    invalid('Provide a complete Xiaohongshu note URL');
  }
  const id = url.pathname.match(/^\/(?:explore|discovery\/item)\/([a-f0-9]{24})\/?$/i)?.[1];
  if (url.origin !== 'https://www.xiaohongshu.com' || url.username || url.password || !id) {
    invalid('Provide an HTTPS Xiaohongshu note URL');
  }

  const urlToken = url.searchParams.get('xsec_token') || undefined;
  const xsecSource = url.searchParams.get('xsec_source') || undefined;
  if (
    url.searchParams.getAll('xsec_token').length > 1 ||
    (feedId && feedId !== id) ||
    (xsecToken && urlToken && xsecToken !== urlToken)
  ) {
    invalid('Note ID or token conflicts with the note URL');
  }
  return { feedId: id, xsecToken: xsecToken || urlToken, xsecSource };
}
