import type { Campaign, InboxReplyItem, MailMergeDraftItem } from '../types';

export type MailboxFolderKey =
  | 'all'
  | 'inbox'
  | 'starred'
  | 'sent'
  | 'drafts'
  | 'scheduled'
  | 'spam'
  | 'trash';

export type MailboxEntry =
  | {
      kind: 'campaign';
      itemKey: string;
      legacyKey: string;
      sortTime: string;
      campaign: Campaign;
    }
  | {
      kind: 'merge_draft';
      itemKey: string;
      legacyKey?: undefined;
      sortTime: string;
      draft: MailMergeDraftItem;
    }
  | {
      kind: 'reply';
      itemKey: string;
      legacyKey?: undefined;
      sortTime: string;
      reply: InboxReplyItem;
    };

export function isItemInSet(
  setList: string[],
  entry: { itemKey: string; legacyKey?: string },
): boolean {
  return (
    setList.includes(entry.itemKey) ||
    (entry.legacyKey !== undefined && setList.includes(entry.legacyKey))
  );
}

export function readStringListStorage(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function buildMailboxCollections(params: {
  campaigns: Campaign[];
  drafts: MailMergeDraftItem[];
  replies: InboxReplyItem[];
  starredIds: string[];
  trashedIds: string[];
  permanentlyDismissedReplyKeys?: string[];
}): Record<MailboxFolderKey, MailboxEntry[]> {
  const {
    campaigns,
    drafts,
    replies,
    starredIds,
    trashedIds,
    permanentlyDismissedReplyKeys = [],
  } = params;

  const campaignEntries: MailboxEntry[] = campaigns.map((c) => ({
    kind: 'campaign',
    itemKey: `camp:${c.id}`,
    legacyKey: String(c.id),
    sortTime: c.created_at || '',
    campaign: c,
  }));

  const draftEntries: MailboxEntry[] = drafts.map((d) => ({
    kind: 'merge_draft',
    itemKey: `draft:${d.id}`,
    sortTime: d.updated_at || d.created_at || '',
    draft: d,
  }));

  const replyEntries: MailboxEntry[] = replies
    .filter((r) => !permanentlyDismissedReplyKeys.includes(`reply:${r.event_id}`))
    .map((r) => ({
      kind: 'reply',
      itemKey: `reply:${r.event_id}`,
      sortTime: r.created_at || '',
      reply: r,
    }));

  const isTrashed = (e: MailboxEntry) => isItemInSet(trashedIds, e);
  const isStarred = (e: MailboxEntry) => isItemInSet(starredIds, e);

  const activeCampaigns = campaignEntries.filter((e) => !isTrashed(e));
  const activeDrafts = draftEntries.filter((e) => !isTrashed(e));
  const activeReplies = replyEntries.filter((e) => !isTrashed(e));

  const sortByNewest = (list: MailboxEntry[]) =>
    [...list].sort((a, b) => (b.sortTime || '').localeCompare(a.sortTime || ''));

  // 1. Main Mail Merge Workspace ('all'): submitted outreach batches (sent or scheduled/active/paused, not unsent drafts)
  const all = sortByNewest(
    activeCampaigns.filter((e) => e.kind === 'campaign' && e.campaign.status !== 'draft'),
  );

  // 2. Inbox: received replies from recipients
  const inbox = sortByNewest(activeReplies);

  // 3. Sent Mails: outreach campaigns with >= 1 delivered email
  const sent = sortByNewest(
    activeCampaigns.filter(
      (e) => e.kind === 'campaign' && (e.campaign.summary?.sent ?? 0) > 0,
    ),
  );

  // 4. Drafts: all unsent Mail Merge composer drafts + any draft-status campaigns
  const draftsList = sortByNewest([
    ...activeDrafts,
    ...activeCampaigns.filter((e) => e.kind === 'campaign' && e.campaign.status === 'draft'),
  ]);

  // 5. Scheduled Mails: active/paused campaigns with pending scheduled sends in queue
  const scheduled = sortByNewest(
    activeCampaigns.filter(
      (e) =>
        e.kind === 'campaign' &&
        e.campaign.status !== 'draft' &&
        (e.campaign.summary?.pending ?? 0) > 0,
    ),
  );

  // 6. Bounces & Spam: campaigns that encountered bounced or failed deliveries
  const spam = sortByNewest(
    activeCampaigns.filter(
      (e) => e.kind === 'campaign' && (e.campaign.summary?.bounces ?? 0) > 0,
    ),
  );

  // 7. Starred Mails: any non-trashed starred item (campaign, draft, or inbox reply)
  const starred = sortByNewest(
    [...activeCampaigns, ...activeDrafts, ...activeReplies].filter(isStarred),
  );

  // 8. Trash: any trashed item (campaign, draft, or inbox reply)
  const trash = sortByNewest(
    [...campaignEntries, ...draftEntries, ...replyEntries].filter(isTrashed),
  );

  return {
    all,
    inbox,
    starred,
    sent,
    drafts: draftsList,
    scheduled,
    spam,
    trash,
  };
}
