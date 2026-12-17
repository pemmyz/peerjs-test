// ==========================================
// UI Rendering, Formatting & Server Ping
// ==========================================

import { SERVER_PING_INTERVAL } from "./config.js";
import { dom, state } from "./state.js";

export function setStatus(text) {
    if (dom.status) {
        dom.status.textContent = text;
    }
}

export function setMediaStatus(text) {
    if (dom.mediaStatusEl) {
        dom.mediaStatusEl.textContent = text;
    }
}

export function sanitizeUsername(name, fallbackId = "") {
    if (typeof name === "string") {
        const trimmed = name.trim().slice(0, 24);
        if (trimmed) return trimmed;
    }
    return fallbackId ? `User-${fallbackId.slice(0, 4)}` : state.defaultUsername;
}

export function getUsername() {
    const raw = dom.usernameInput ? dom.usernameInput.value : "";
    const peerId = state.peer && state.peer.id ? state.peer.id : "";
    return sanitizeUsername(raw, peerId);
}

export function getDisplayNameForPeer(peerId, fallbackName = null) {
    if (state.peer && peerId === state.peer.id) {
        return getUsername();
    }
    if (!state.isHost && state.roomUsers.length > 0) {
        const found = state.roomUsers.find(u => u.id === peerId);
        if (found && found.username) return found.username;
    }
    const entry = state.peers.get(peerId);
    if (entry && entry.username) return entry.username;
    return sanitizeUsername(fallbackName, peerId);
}

export function formatTime(ts) {
    return new Date(ts || Date.now()).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit"
    });
}

export function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function addMessage(sender, message, options = {}) {
    const item = document.createElement("p");
    item.className = "msg-row";

    const timeSpan = document.createElement("span");
    timeSpan.className = "msg-time";
    timeSpan.textContent = `[${formatTime(options.timestamp)}]`;

    const textSpan = document.createElement("span");
    textSpan.textContent = `${sender}: ${message}`;

    item.appendChild(timeSpan);
    item.appendChild(textSpan);

    let statusSpan = null;
    if (options.isSelf) {
        statusSpan = document.createElement("span");
        statusSpan.className = "msg-status queued";
        statusSpan.textContent = options.initialStatus || "[Queued]";
        item.appendChild(statusSpan);
    }

    dom.messages.appendChild(item);
    dom.messages.scrollTop = dom.messages.scrollHeight;
    return statusSpan;
}

export function addSystemMessage(text) {
    addMessage("SYSTEM", text);
}

export function refreshVideoLabels() {
    if (dom.localVideoCardEl) {
        const localLabel = dom.localVideoCardEl.querySelector(".video-label");
        if (localLabel) {
            localLabel.textContent = `You (${getUsername()})`;
        }
    }

    for (const [remotePeerId, info] of state.incomingMediaCalls.entries()) {
        if (info.labelEl) {
            const name = getDisplayNameForPeer(remotePeerId, info.fallbackName);
            info.labelEl.textContent = info.autoplayMuted ? `${name} (click to unmute)` : name;
        }
    }
}

export function renderUserList() {
    if (!dom.userListEl) return;

    dom.userListEl.innerHTML = "";

    if (!state.isHost && state.roomUsers.length > 0) {
        let activeCount = 0;
        for (const u of state.roomUsers) {
            if (u.connected) activeCount++;
            const isSelf = state.peer && u.id === state.peer.id;
            const isRelay = u.role === "host";
            const li = document.createElement("li");
            li.className = "user-item";

            const roleMeta = isRelay ? " · Relay Host" : "";
            const selfMeta = isSelf ? " · You" : "";
            const statusClass = isRelay ? "host" : (u.connected ? "connected" : "reconnecting");
            const statusLabel = isRelay ? "Host" : (u.connected ? "Connected" : "Reconnecting");

            li.innerHTML = `
                <div>
                    <strong>${escapeHtml(u.username)}</strong>
                    <span class="user-meta">(${escapeHtml(u.id.slice(0, 8))}…${roleMeta}${selfMeta})</span>
                </div>
                <span class="user-status ${statusClass}">${statusLabel}</span>
            `;
            dom.userListEl.appendChild(li);
        }
        if (dom.userCountEl) {
            dom.userCountEl.textContent = String(activeCount || state.roomUsers.length);
        }
        refreshVideoLabels();
        return;
    }

    // Host view (or Client before first roster sync)
    const selfLi = document.createElement("li");
    selfLi.className = "user-item";
    const selfRole = state.isHost ? " · Relay Host" : "";
    const selfIdSuffix = state.peer && state.peer.id ? ` · ${escapeHtml(state.peer.id.slice(0, 8))}…` : "";
    selfLi.innerHTML = `<div><strong>${escapeHtml(getUsername())}</strong> <span class="user-meta">(You${selfRole}${selfIdSuffix})</span></div><span class="user-status ${state.isHost ? "host" : "connected"}">${state.isHost ? "Host" : "Online"}</span>`;
    dom.userListEl.appendChild(selfLi);

    let activeCount = 1;
    for (const entry of state.peers.values()) {
        if (entry.left) continue;

        const isOpen = Boolean(entry.conn && entry.conn.open);
        if (isOpen) activeCount++;

        const li = document.createElement("li");
        li.className = "user-item";

        const pingText = isOpen && typeof entry.rtt === "number" ? ` · ${entry.rtt} ms` : "";
        const queueText = entry.outbox.length > 0 ? ` · ${entry.outbox.length} queued` : "";
        const roleLabel = !state.isHost && entry.id === state.hostPeerId ? " · Relay Host" : "";

        li.innerHTML = `
            <div>
                <strong>${escapeHtml(entry.username)}</strong>
                <span class="user-meta">(${escapeHtml(entry.id.slice(0, 8))}…${roleLabel}${pingText}${queueText})</span>
            </div>
            <span class="user-status ${isOpen ? "connected" : "reconnecting"}">
                ${isOpen ? "Connected" : "Reconnecting"}
            </span>
        `;
        dom.userListEl.appendChild(li);
    }

    if (dom.userCountEl) {
        dom.userCountEl.textContent = String(activeCount);
    }
    refreshVideoLabels();
}

export function updatePingUI(element, ms) {
    if (!element) return;

    element.classList.remove("ping-good", "ping-medium", "ping-bad");

    if (typeof ms !== "number" || Number.isNaN(ms)) {
        element.textContent = "-- ms";
        return;
    }

    element.textContent = `${ms} ms`;

    if (ms < 80) {
        element.classList.add("ping-good");
    } else if (ms <= 180) {
        element.classList.add("ping-medium");
    } else {
        element.classList.add("ping-bad");
    }
}

export function updateAggregatedPing() {
    const rtts = [];
    for (const entry of state.peers.values()) {
        if (entry.conn && entry.conn.open && typeof entry.rtt === "number") {
            rtts.push(entry.rtt);
        }
    }

    if (rtts.length === 0) {
        updatePingUI(dom.playerPingEl, null);
        return;
    }

    const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length);
    updatePingUI(dom.playerPingEl, avg);
}

export function updateRoomStatus() {
    if (state.isHost) {
        const openCount = Array.from(state.peers.values()).filter(e => e.conn && e.conn.open).length;
        setStatus(`Hosting room relay (${openCount} client${openCount === 1 ? "" : "s"} connected)`);
        return;
    }

    const openCount = Array.from(state.peers.values()).filter(e => e.conn && e.conn.open).length;
    if (openCount > 0) {
        setStatus("Connected to room relay host");
    } else if (state.peers.size > 0) {
        setStatus("Relay host disconnected. Reconnecting...");
    } else if (state.peer && state.peer.id && !state.peer.disconnected) {
        setStatus("Connected to PeerJS Cloud");
    }
}

export function updateQueueStatusUI() {
    if (!dom.queueStatusEl) return;

    const pendingIds = new Set(state.globalPendingQueue.map(m => m.id));
    for (const entry of state.peers.values()) {
        for (const item of entry.outbox) {
            pendingIds.add(item.id);
        }
    }

    if (pendingIds.size > 0) {
        dom.queueStatusEl.textContent = `Buffered messages waiting for delivery: ${pendingIds.size}`;
    } else if (state.sentMessages.size > 0) {
        dom.queueStatusEl.textContent = "All sent messages delivered.";
    } else {
        dom.queueStatusEl.textContent = "";
    }
}

// ==========================================
// SERVER PING (PEERJS SIGNALING SERVER)
// ==========================================

export function getSignalingHttpUrl() {
    const opts = (state.peer && state.peer.options) || {};
    const protocol = opts.secure === false ? "http" : "https";
    const host = opts.host || "0.peerjs.com";
    const port = opts.port ? `:${opts.port}` : "";
    const path = opts.path || "/";
    return `${protocol}://${host}${port}${path}`;
}

export async function measureServerPing() {
    if (state.destroyed) return;

    const url = `${getSignalingHttpUrl()}?_=${Date.now()}`;
    const start = performance.now();

    try {
        const response = await fetch(url, {
            method: "GET",
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const rtt = Math.max(0, Math.round(performance.now() - start));
        updatePingUI(dom.serverPingEl, rtt);
    } catch (error) {
        console.warn("Server ping failed:", error);
        updatePingUI(dom.serverPingEl, null);
    }
}

export function startServerPing() {
    stopServerPing();
    measureServerPing();

    state.serverPingTimer = setInterval(() => {
        measureServerPing();
    }, SERVER_PING_INTERVAL);
}

export function stopServerPing() {
    if (state.serverPingTimer) {
        clearInterval(state.serverPingTimer);
        state.serverPingTimer = null;
    }
}
