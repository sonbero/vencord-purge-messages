/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { LogType, PurgeOptions, PurgeResult, PurgeSnapshot, runPurge } from "./purger";

export interface LogEntry {
    type: LogType;
    message: string;
    time: string;
}

interface RunnerState {
    running: boolean;
    stopRequested: boolean;
    logs: LogEntry[];
    snapshot: PurgeSnapshot;
    lastError?: string;
}

const state: RunnerState = {
    running: false,
    stopRequested: false,
    logs: [],
    snapshot: { deleted: 0, failed: 0, total: 0, elapsedMs: 0, etrMs: 0 },
    lastError: undefined
};

const listeners = new Set<() => void>();

function emit() {
    listeners.forEach(l => l());
}

function pushLog(type: LogType, message: string) {
    state.logs = [...state.logs.slice(-400), { type, message, time: new Date().toLocaleTimeString() }];
    emit();
}

export const runner = {
    get running() { return state.running; },
    get snapshot() { return state.snapshot; },
    get logs() { return state.logs; },
    get lastError() { return state.lastError; },

    subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },

    isStopped() {
        return state.stopRequested;
    },

    stop() {
        if (!state.running) return;
        state.stopRequested = true;
        pushLog("warn", "Stopping after the current message...");
    },

    start(options: PurgeOptions): Promise<void> {
        if (state.running) return Promise.resolve();

        state.running = true;
        state.stopRequested = false;
        state.lastError = undefined;
        state.logs = [];
        state.snapshot = { deleted: 0, failed: 0, total: 0, elapsedMs: 0, etrMs: 0 };
        emit();

        return runPurge(options, {
            log: pushLog,
            onProgress: snapshot => {
                state.snapshot = snapshot;
                emit();
            },
            isStopped: () => state.stopRequested
        })
            .then(result => {
                state.lastError = result.error;
                pushLog(
                    result.error ? "error" : "success",
                    result.error
                        ?? `Done. ${result.deleted} deleted, ${result.failed} failed`
                            + (result.skipped ? `, ${result.skipped} skipped (didn't match or not yours)` : "")
                            + `.`
                );
            })
            .catch((e: any) => {
                const message = e?.message ?? "Unexpected error.";
                state.lastError = message;
                pushLog("error", message);
            })
            .finally(() => {
                state.running = false;
                state.stopRequested = false;
                emit();
            });
    }
};
