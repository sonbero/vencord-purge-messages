/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Message } from "@vencord/discord-types";
import { ChannelStore, RestAPI } from "@webpack/common";

const DISCORD_EPOCH = 1420070400000n;
const SNOWFLAKE_SHIFT = 22n;

export type LogType = "info" | "warn" | "error" | "success" | "debug";

export interface PurgeOptions {
    channelId: string;
    /** empty string deletes everyone's messages (needs Manage Messages) */
    authorId: string;
    content: string;
    hasLink: boolean;
    hasFile: boolean;
    includePinned: boolean;
    /** client side regular expression, matched against message content */
    pattern: string;
    /** message id or date, delete messages after this */
    minId: string;
    /** message id or date, delete messages before this */
    maxId: string;
    /** safety cap, 0 = unlimited */
    maxMessages: number;
    searchDelay: number;
    deleteDelay: number;
}

export interface PurgeSnapshot {
    deleted: number;
    failed: number;
    total: number;
    elapsedMs: number;
    etrMs: number;
}

export interface PurgeCallbacks {
    log(type: LogType, message: string): void;
    onProgress(snapshot: PurgeSnapshot): void;
    isStopped(): boolean;
}

export interface PurgeResult {
    deleted: number;
    failed: number;
    skipped: number;
    scanned: number;
    stopped: boolean;
    error?: string;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Accepts a message id or any date string, returns a snowflake for the API */
export function toSnowflake(value: string): string | undefined {
    const v = value.trim();
    if (!v) return undefined;
    if (/^\d{5,}$/.test(v)) return v;

    const time = Date.parse(v);
    if (Number.isNaN(time)) return undefined;
    return String(BigInt(time - Number(DISCORD_EPOCH)) << SNOWFLAKE_SHIFT);
}

function getStatus(e: any): number | undefined {
    return e?.status ?? e?.body?.status;
}

function getRetryAfter(e: any): number {
    const seconds = e?.body?.retry_after ?? e?.body?.retryAfter;
    return typeof seconds === "number" ? seconds * 1000 : 5000;
}

const LINK_RE = /https?:\/\/|www\./i;

const DELETABLE = (msg: Message, includePinned: boolean) =>
    (msg.type === 0 || (msg.type >= 6 && msg.type <= 21)) && (includePinned || !msg.pinned);

/**
 * Fetch a batch of messages via /channels/{id}/messages.
 *
 * We delete newest-first, walking the channel from the top down.
 * Pagination uses before=cursor which returns messages OLDER than the cursor
 * (newest-first), i.e. the next page we have not seen. `after=minId` is the
 * API-side floor so we stop fetching once we reach the lower bound.
 */
async function fetchBatch(
    channelId: string,
    options: PurgeOptions,
    beforeCursor: string | undefined,
    log: PurgeCallbacks["log"]
) {
    const query: Record<string, any> = { limit: 100 };

    // first page starts at maxId (exclusive upper bound); later pages continue
    // from the oldest message of the previous batch
    const start = beforeCursor ?? toSnowflake(options.maxId);
    if (start) query.before = start;

    const minId = toSnowflake(options.minId);
    if (minId) query.after = minId;

    for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) await sleep(options.searchDelay);
        try {
            const res = await RestAPI.get({
                url: `/channels/${channelId}/messages`,
                query,
                retries: 2
            });
            const body = res?.body;
            return Array.isArray(body) ? body as Message[] : [];
        } catch (e: any) {
            const status = getStatus(e);
            if (status === 429) {
                const wait = getRetryAfter(e);
                log("warn", `Rate limited, cooling down ${(wait / 1000).toFixed(1)}s...`);
                continue;
            }
            throw e;
        }
    }

    log("error", "Fetching messages kept failing, stopping this channel.");
    return null;
}

function summarize(msg: Message) {
    const author = msg.author?.username ?? "unknown";
    const content = msg.content?.replace(/\n/g, " ").slice(0, 80) || "[attachment]";
    return `${author}: ${content}`;
}

type DeleteOutcome = "ok" | "gone" | "skip" | "forbidden" | "failed";

async function deleteOne(channelId: string, messageId: string): Promise<DeleteOutcome> {
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            await RestAPI.del(`/channels/${channelId}/messages/${messageId}`);
            return "ok";
        } catch (e: any) {
            const status = getStatus(e);

            if (status === 404) return "gone";
            if (status === 400) return "skip";
            if (status === 403) return "forbidden";
            if (status === 429) {
                await sleep(getRetryAfter(e));
                continue;
            }
            if (attempt === 2) return "failed";
            await sleep(1000);
        }
    }
    return "failed";
}

export async function runPurge(options: PurgeOptions, callbacks: PurgeCallbacks): Promise<PurgeResult> {
    const { log, onProgress, isStopped } = callbacks;

    let regex: RegExp | null = null;
    if (options.pattern.trim()) {
        try {
            regex = new RegExp(options.pattern, "i");
        } catch {
            const message = `Invalid regular expression: ${options.pattern}`;
            log("error", message);
            return { deleted: 0, failed: 0, skipped: 0, scanned: 0, stopped: true, error: message };
        }
    }

    const channel = ChannelStore.getChannel(options.channelId);
    const guildId = channel?.guild_id ?? null;

    const startTime = Date.now();
    let deleted = 0;
    let failed = 0;
    let skipped = 0;
    let scanned = 0;
    let stopped = false;
    let error: string | undefined;
    let warnedForbidden = false;

    const report = () => {
        const elapsedMs = Date.now() - startTime;
        const done = deleted + failed;
        const remaining = Math.max(scanned - done, 0);
        const avg = done > 0 ? elapsedMs / done : options.deleteDelay;
        onProgress({ deleted, failed, total: scanned, elapsedMs, etrMs: remaining * avg });
    };

    const passesAll = (msg: Message) => {
        if (options.authorId && msg.author?.id !== options.authorId) return false;
        if (options.content && !(msg.content ?? "").includes(options.content)) return false;
        if (regex && !regex.test(msg.content ?? "")) return false;
        if (options.hasLink && !LINK_RE.test(msg.content ?? "")) return false;
        if (options.hasFile && !(msg.attachments?.length)) return false;
        if (!DELETABLE(msg, options.includePinned)) return false;
        return true;
    };

    try {
        const name = channel?.name ? `#${channel.name}` : guildId ? options.channelId : "DM";
        log("success", `Starting purge in ${name}`);
        if (options.authorId) log("info", `Only YOUR messages (skipping everyone else's)`);
        else if (guildId) log("warn", "Deleting EVERYONE'S messages (Manage Messages)");
        else log("warn", "No author filter: in DMs you can only delete your own messages, the rest will be skipped");
        if (options.content) log("info", `Filter: containing "${options.content}"`);
        if (regex) log("info", `Filter: pattern /${options.pattern}/i`);
        if (options.hasLink) log("info", "Filter: only messages with links");
        if (options.hasFile) log("info", "Filter: only messages with attachments");
        if (options.maxMessages > 0) log("info", `Limit: ${options.maxMessages} messages`);
        if (options.minId) log("info", `After: ${options.minId}`);
        if (options.maxId) log("info", `Before: ${options.maxId}`);

        let cursor: string | undefined;
        let lowestSeen = "";
        let exhausted = false;

        while (!isStopped() && !exhausted) {
            if (options.maxMessages > 0 && deleted >= options.maxMessages) break;

            const batch = await fetchBatch(options.channelId, options, cursor, log);
            if (batch === null) break;
            if (batch.length === 0) {
                log("success", "Reached the end of the channel (or the After bound).");
                break;
            }

            // API returns newest-first already; be explicit and delete newest first
            batch.sort((a, b) => (a.id > b.id ? -1 : 1));

            const lowest = batch[batch.length - 1].id;
            if (lowest <= lowestSeen) {
                // API gave us nothing older, avoid an infinite loop
                exhausted = true;
                break;
            }
            lowestSeen = lowest;

            scanned += batch.length;
            const matched = batch.filter(passesAll);
            log("info", `Fetched ${batch.length} messages${cursor ? " (older page)" : ""}, ${matched.length} match the filters`);
            report();

            for (const msg of matched) {
                if (isStopped()) {
                    stopped = true;
                    break;
                }
                if (options.maxMessages > 0 && deleted >= options.maxMessages) break;

                const outcome = await deleteOne(msg.channel_id ?? options.channelId, msg.id);

                if (outcome === "ok" || outcome === "gone") {
                    deleted++;
                    log("debug", `[${deleted}] ${summarize(msg)}`);
                } else if (outcome === "forbidden") {
                    skipped++;
                    if (!warnedForbidden) {
                        warnedForbidden = true;
                        log("warn", "You cannot delete other people's messages here. Choose 'Only my messages' to skip theirs cleanly.");
                    }
                } else if (outcome === "skip") {
                    skipped++;
                    log("warn", `Skipped (not deletable): ${summarize(msg)}`);
                } else {
                    failed++;
                    log("warn", `Failed: ${summarize(msg)}`);
                }

                report();
                await sleep(options.deleteDelay);
            }

            if (stopped) break;

            // paginate down: next fetch returns messages older than this batch's oldest
            cursor = lowest;

            await sleep(options.searchDelay);
        }
    } catch (e: any) {
        const status = getStatus(e);
        error = status === 403
            ? "Missing permission to delete these messages."
            : e?.body?.message ?? e?.message ?? "The purge stopped unexpectedly.";
        log("error", error ?? "The purge stopped unexpectedly.");
    }

    return { deleted, failed, skipped, scanned, stopped: stopped || Boolean(error), error };
}
