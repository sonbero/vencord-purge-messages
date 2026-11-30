/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ChatBarButton } from "@api/ChatButtons";
import { addContextMenuPatch, findGroupChildrenByChildId, NavContextMenuPatchCallback, removeContextMenuPatch } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { ChannelStore, Menu, showToast, UserStore } from "@webpack/common";

import { runner } from "./runner";
import { PurgeOptions } from "./purger";
import { openUndiscordModal } from "./UndiscordWindow";

const settings = definePluginSettings({
    enabledInDMs: {
        type: OptionType.BOOLEAN,
        description: "Show the purge option in direct messages as well as servers.",
        default: true
    },
    showChatButton: {
        type: OptionType.BOOLEAN,
        description: "Show a purge button in the chat box toolbar.",
        default: true
    },
    showFloatingWidget: {
        type: OptionType.BOOLEAN,
        description: "Show a small progress bubble in the corner while a purge runs.",
        default: true
    }
});

async function start(options: PurgeOptions) {
    if (runner.running) {
        showToast({ text: "A purge is already running.", variant: "critical" });
        return;
    }

    await runner.start(options);

    if (runner.lastError) {
        showToast({ text: runner.lastError, variant: "critical" });
    } else {
        showToast({
            text: `Purge finished: ${runner.snapshot.deleted} deleted.`,
            variant: "success"
        });
    }
}

function openWindow(channel: Channel | null) {
    if (runner.running) {
        showToast({ text: "A purge is already running. Use the bubble in the corner to stop it.", variant: "critical" });
        return;
    }

    openUndiscordModal({
        initialChannel: channel,
        initialAuthorId: UserStore.getCurrentUser()?.id ?? "",
        start
    });
}

const channelContextPatch: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; }) => {
    if (!channel || channel.isCategory()) return;
    if (!settings.store.enabledInDMs && !channel.guild_id) return;

    addPurgeItem(children, channel);
};

// The DM list right click menu passes props.user, other menus pass props.userId or props.channel
const userContextPatch: NavContextMenuPatchCallback = (children, props: any) => {
    if (!settings.store.enabledInDMs) return;

    const userId: string | undefined = props?.userId ?? props?.user?.id;
    if (!userId) return;

    const dmId = ChannelStore.getDMFromUserId(userId);
    const channel = dmId ? ChannelStore.getChannel(dmId) : undefined;
    if (!channel) return;

    addPurgeItem(children, channel);
};

function addPurgeItem(children: Array<React.ReactElement<any> | null>, channel: Channel) {
    if (children.some(child => child?.props?.id === "vc-purge-messages")) return;

    const group = findGroupChildrenByChildId("mark-channel-read", children) ?? children;

    group.push(
        <Menu.MenuItem
            id="vc-purge-messages"
            label="Purge Messages"
            color="danger"
            action={() => openWindow(channel)}
        />
    );
}

function TrashIcon({ height = 20, width = 20 }: { height?: number | string; width?: number | string; }) {
    return (
        <svg height={height} width={width} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M15 3.999V2H9V3.999H3V5.999H21V3.999H15Z" />
            <path d="M5 6.99902V18.999C5 20.101 5.897 20.999 7 20.999H17C18.103 20.999 19 20.101 19 18.999V6.99902H5ZM11 17H9V11H11V17ZM15 17H13V11H15V17Z" />
        </svg>
    );
}

export default definePlugin({
    name: "PurgeMessages",
    description: "Bulk delete messages in any DM or channel. Click the trash icon in the chat box, or right click a profile. Runs in the background with a progress bubble.",
    authors: [{ name: "sonbero", id: 0n }],
    tags: ["Chat", "Utility"],
    searchTerms: ["purge", "delete", "bulk", "undiscord", "prune", "clear"],
    settings,

    chatBarButton: {
        icon: TrashIcon,
        render({ channel, isMainChat }) {
            if (!settings.store.showChatButton || !isMainChat) return null;
            if (!settings.store.enabledInDMs && !channel.guild_id) return null;

            return (
                <ChatBarButton
                    tooltip="Purge Messages"
                    onClick={() => openWindow(channel)}
                >
                    <ErrorBoundary noop>
                        <TrashIcon height={18} width={18} />
                    </ErrorBoundary>
                </ChatBarButton>
            );
        }
    },

    start() {
        addContextMenuPatch(["channel-context", "gdm-context"], channelContextPatch);
        addContextMenuPatch("user-context", userContextPatch);
    },

    stop() {
        removeContextMenuPatch(["channel-context", "gdm-context"], channelContextPatch);
        removeContextMenuPatch("user-context", userContextPatch);
    }
});
