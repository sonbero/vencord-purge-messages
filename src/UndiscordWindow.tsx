/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { Channel } from "@vencord/discord-types";
import { classNameFactory } from "@utils/css";
import { Modal, openModal, React, TextInput, UserStore, useEffect, useRef, useState } from "@webpack/common";

import { PurgeOptions, PurgeSnapshot } from "./purger";
import { runner } from "./runner";

const cl = classNameFactory("vc-undiscord-");

/** Subscribe to the runner without Discord's useStateFromStores (needs a real Flux store) */
function useRunner() {
    const [, force] = useState(0);
    useEffect(() => {
        const unsubscribe = runner.subscribe(() => force(n => n + 1));
        return () => { unsubscribe(); };
    }, []);
    return {
        running: runner.running,
        snapshot: runner.snapshot,
        logs: runner.logs
    };
}

/* ================= floating bubble (plain DOM so it survives the modal closing) ================= */

const Bubble = {
    root: null as HTMLDivElement | null,

    ensure() {
        if (this.root) return this.root;
        const el = document.createElement("div");
        el.className = cl("bubble");
        el.innerHTML = `
            <div class="${cl("bubble-row")}">
                <span class="${cl("bubble-title")}">Purging…</span>
                <button class="${cl("bubble-stop")}">Stop</button>
            </div>
            <div class="${cl("bubble-track")}"><div class="${cl("bubble-fill")}"></div></div>
            <div class="${cl("bubble-row")}">
                <span class="${cl("bubble-count")}">0 deleted</span>
                <span class="${cl("bubble-percent")}">0%</span>
            </div>`;
        el.querySelector("button")!.addEventListener("click", () => runner.stop());
        document.body.appendChild(el);
        this.root = el;
        return el;
    },

    update(snapshot: PurgeSnapshot) {
        const el = this.root;
        if (!el) return;

        const done = snapshot.deleted + snapshot.failed;
        const percent = snapshot.total > 0 ? Math.min(100, Math.round(done / snapshot.total * 100)) : 0;

        (el.querySelector(`.${cl("bubble-fill")}`) as HTMLElement).style.width = `${percent}%`;
        el.querySelector(`.${cl("bubble-count")}`)!.textContent =
            `${snapshot.deleted} deleted${snapshot.failed ? `, ${snapshot.failed} failed` : ""}`;
        el.querySelector(`.${cl("bubble-percent")}`)!.textContent = `${percent}%`;
    },

    destroy() {
        this.root?.remove();
        this.root = null;
    }
};

// hook the runner so the bubble appears while a purge runs
runner.subscribe(() => {
    if (runner.running) {
        Bubble.ensure();
        Bubble.update(runner.snapshot);
    } else {
        Bubble.destroy();
    }
});

/* ================= window ================= */

export function openUndiscordModal(props: {
    initialChannel: Channel | null;
    initialAuthorId: string;
    start(options: PurgeOptions): Promise<void>;
}) {
    openModal(modalProps => (
        <PurgeWindow
            {...modalProps}
            {...props}
        />
    ));
}

interface PurgeWindowProps {
    initialChannel: Channel | null;
    initialAuthorId: string;
    start(options: PurgeOptions): Promise<void>;
    transitionState: number;
    onClose(): void;
}

function Check({ checked, onChange, label }: { checked: boolean; onChange(v: boolean): void; label: string; }) {
    return (
        <label className={cl("row")}>
            <input type="checkbox" checked={checked} onChange={e => onChange(e.currentTarget.checked)} />
            <span>{label}</span>
        </label>
    );
}

function PurgeWindow({ initialChannel, initialAuthorId, start, transitionState, onClose }: PurgeWindowProps) {
    const [authorId, setAuthorId] = useState(initialAuthorId);
    const [everyone, setEveryone] = useState(false);
    const [content, setContent] = useState("");
    const [pattern, setPattern] = useState("");
    const [hasLink, setHasLink] = useState(false);
    const [hasFile, setHasFile] = useState(false);
    const [after, setAfter] = useState("");
    const [before, setBefore] = useState("");
    const [includePinned, setIncludePinned] = useState(false);
    const [deleteDelay, setDeleteDelay] = useState(1000);
    const [maxMessages, setMaxMessages] = useState("0");
    const [showFilters, setShowFilters] = useState(false);

    const [logs, setLogs] = useState<{ type: string; message: string; }[]>([]);
    const logRef = useRef<HTMLDivElement>(null);

    const { running, snapshot } = useRunner();

    // mirror runner logs into local state
    useEffect(() => {
        const unsubscribe = runner.subscribe(() => setLogs(runner.logs.map(l => ({ type: l.type, message: l.message }))));
        return () => { unsubscribe(); };
    }, []);

    useEffect(() => {
        const el = logRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [logs]);

    function run() {
        void start({
            channelId: initialChannel?.id ?? "",
            authorId: everyone ? "" : authorId,
            content: content.trim(),
            hasLink,
            hasFile,
            includePinned,
            pattern: pattern.trim(),
            minId: after.trim(),
            maxId: before.trim(),
            maxMessages: Math.max(0, Math.floor(Number(maxMessages) || 0)),
            searchDelay: Math.max(deleteDelay, 500),
            deleteDelay
        });
    }

    const done = snapshot.deleted + snapshot.failed;
    const percent = snapshot.total > 0 ? Math.min(100, Math.round(done / snapshot.total * 100)) : 0;
    const filterCount = [content.trim(), pattern.trim(), hasLink && "links", hasFile && "files"].filter(Boolean).length;

    return (
        <ErrorBoundary>
            <Modal
                transitionState={transitionState}
                onClose={onClose}
                title="Purge Messages"
                size="md"
            >
            <div className={cl("simple")}>
                <div className={cl("target")}>
                    Deleting in <b>{initialChannel?.name ? `#${initialChannel.name}` : "this DM"}</b>
                </div>

                <div className={cl("group")}>
                    <div className={cl("label")}>Whose messages</div>
                    <Check
                        checked={!everyone}
                        onChange={v => setEveryone(!v)}
                        label="Only mine (default, always allowed)"
                    />
                    <Check
                        checked={everyone}
                        onChange={v => setEveryone(v)}
                        label="Everyone's (needs Manage Messages)"
                    />
                </div>

                <div className={cl("group")}>
                    <div className={cl("label")}>Only delete messages containing…</div>
                    <TextInput value={content} onChange={setContent} placeholder="Leave empty to delete everything" />
                </div>

                <button className={cl("filter-toggle")} onClick={() => setShowFilters(v => !v)}>
                    {showFilters ? "▾" : "▸"} More filters{filterCount > 0 ? ` (${filterCount} active)` : ""}
                </button>

                {showFilters && (
                    <div className={cl("filters")}>
                        <div className={cl("group")}>
                            <div className={cl("label")}>Regex pattern</div>
                            <Flex gap="0.25em" alignItems="center">
                                <span className={cl("slash")}>/</span>
                                <TextInput value={pattern} onChange={setPattern} placeholder="regular expression" />
                                <span className={cl("slash")}>/</span>
                            </Flex>
                        </div>
                        <Check checked={hasLink} onChange={setHasLink} label="Only messages with links" />
                        <Check checked={hasFile} onChange={setHasFile} label="Only messages with attachments" />
                    </div>
                )}

                <Flex gap="0.5em">
                    <div className={cl("group")} style={{ flex: 1 }}>
                        <div className={cl("label")}>After (date or message ID)</div>
                        <TextInput value={after} onChange={setAfter} placeholder="e.g. 2024-06-01" />
                    </div>
                    <div className={cl("group")} style={{ flex: 1 }}>
                        <div className={cl("label")}>Before</div>
                        <TextInput value={before} onChange={setBefore} placeholder="e.g. 2025-01-01" />
                    </div>
                </Flex>

                <Flex gap="0.5em">
                    <div className={cl("group")} style={{ flex: 1 }}>
                        <div className={cl("label")}>Limit (0 = all)</div>
                        <TextInput value={maxMessages} onChange={setMaxMessages} placeholder="0" />
                    </div>
                    <div className={cl("group")} style={{ flex: 2 }}>
                        <div className={cl("label")}>Speed</div>
                        <Flex gap="0.5em" alignItems="center">
                            <input
                                type="range"
                                min={200}
                                max={5000}
                                step={100}
                                value={deleteDelay}
                                onChange={e => setDeleteDelay(Number(e.currentTarget.value))}
                            />
                            <span className={cl("delay-value")}>{(deleteDelay / 1000).toFixed(1)}s</span>
                        </Flex>
                    </div>
                </Flex>

                <Check
                    checked={includePinned}
                    onChange={setIncludePinned}
                    label="Also delete pinned messages"
                />

                <div className={cl("log")} ref={logRef}>
                    {logs.length === 0
                        ? <div className={cl("log-empty")}>Press Start. Every deleted message shows here.</div>
                        : logs.map((l, i) => (
                            <div key={i} className={`${cl("log-line")} ${cl(l.type)}`}>{l.message}</div>
                        ))}
                </div>

                {running || done > 0 ? (
                    <div className={cl("status")}>
                        <div className={cl("status-track")}>
                            <div className={cl("status-fill")} style={{ width: `${percent}%` }} />
                        </div>
                        <span>{snapshot.deleted} deleted{snapshot.failed ? `, ${snapshot.failed} failed` : ""}</span>
                    </div>
                ) : null}

                <Flex gap="0.5em">
                    {running
                        ? <button className={cl("big-btn")} onClick={() => runner.stop()}>Stop</button>
                        : <button className={`${cl("big-btn")} ${cl("danger")}`} onClick={run}>Start deleting</button>}
                    <button className={cl("big-btn")} onClick={onClose}>Close</button>
                </Flex>

                <div className={cl("hint")}>
                    You can close this window while it runs — a progress bubble stays in the corner.
                </div>
            </div>
            </Modal>
        </ErrorBoundary>
    );
}
