// ==========================================
// WebRTC Webcam/Audio Chat & Fullscreen PiP
// ==========================================

import { dom, state } from "./state.js";
import {
    setMediaStatus,
    getUsername,
    getDisplayNameForPeer,
    refreshVideoLabels
} from "./ui.js";
import { broadcastToOpenPeers } from "./messaging.js";

// ==========================================
// FULLSCREEN REMOTE VIDEO + LOCAL PIP
// ==========================================

export function enterVideoFullscreen(remotePeerId) {
    const info = state.incomingMediaCalls.get(remotePeerId);
    if (!info || !dom.videoGridEl) return;

    for (const entry of state.incomingMediaCalls.values()) {
        if (entry.cardEl) {
            entry.cardEl.classList.remove("fullscreen-active");
        }
    }

    state.fullscreenPeerId = remotePeerId;
    info.cardEl.classList.add("fullscreen-active");
    dom.videoGridEl.classList.add("is-fullscreen");

    if (dom.exitFullscreenBtn) {
        dom.exitFullscreenBtn.classList.remove("hidden");
    }

    if (dom.videoGridEl.requestFullscreen && document.fullscreenElement !== dom.videoGridEl) {
        dom.videoGridEl.requestFullscreen().catch(() => {
            // CSS .is-fullscreen fallback remains active if native fullscreen is blocked
        });
    }
}

export function exitVideoFullscreen() {
    state.fullscreenPeerId = null;

    for (const entry of state.incomingMediaCalls.values()) {
        if (entry.cardEl) {
            entry.cardEl.classList.remove("fullscreen-active");
        }
    }

    if (dom.videoGridEl) {
        dom.videoGridEl.classList.remove("is-fullscreen");
    }

    if (dom.exitFullscreenBtn) {
        dom.exitFullscreenBtn.classList.add("hidden");
    }

    if (document.fullscreenElement === dom.videoGridEl && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
    }
}

export function toggleFullscreenPeer(remotePeerId) {
    if (state.fullscreenPeerId === remotePeerId) {
        exitVideoFullscreen();
    } else {
        enterVideoFullscreen(remotePeerId);
    }
}

export function handleFullscreenChange() {
    if (!document.fullscreenElement && state.fullscreenPeerId) {
        exitVideoFullscreen();
    }
}

// ==========================================
// ACTIVE ROOM PEERS & LOCAL MEDIA CONTROLS
// ==========================================

export function getActiveRoomPeerIds() {
    const ids = new Set();

    if (state.isHost) {
        for (const entry of state.peers.values()) {
            if (!entry.left && entry.conn && entry.conn.open) {
                ids.add(entry.id);
            }
        }
        return ids;
    }

    if (state.roomUsers.length > 0) {
        for (const u of state.roomUsers) {
            if (u.id && (!state.peer || u.id !== state.peer.id) && u.connected) {
                ids.add(u.id);
            }
        }
        return ids;
    }

    if (state.hostPeerId) {
        const hostEntry = state.peers.get(state.hostPeerId);
        if (hostEntry && !hostEntry.left && hostEntry.conn && hostEntry.conn.open) {
            ids.add(state.hostPeerId);
        }
    }

    return ids;
}

export function updateMediaControlsUI() {
    if (!dom.toggleCameraBtn) return;

    const hasStream = Boolean(state.localStream);
    const audioTrack = hasStream ? state.localStream.getAudioTracks()[0] : null;
    const videoTrack = hasStream ? state.localStream.getVideoTracks()[0] : null;

    dom.toggleCameraBtn.textContent = hasStream ? "Stop Camera" : "Start Camera";
    dom.toggleCameraBtn.classList.toggle("danger-btn", hasStream);

    if (dom.toggleMicBtn) {
        dom.toggleMicBtn.disabled = !audioTrack;
        dom.toggleMicBtn.textContent = !audioTrack || audioTrack.enabled ? "Mute Mic" : "Unmute Mic";
    }

    if (dom.toggleVideoBtn) {
        dom.toggleVideoBtn.disabled = !videoTrack;
        dom.toggleVideoBtn.textContent = !videoTrack || videoTrack.enabled ? "Hide Video" : "Show Video";
    }

    if (dom.localVideoCardEl) {
        dom.localVideoCardEl.classList.toggle("hidden", !hasStream);
    }

    refreshVideoLabels();
}

export async function startLocalMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setMediaStatus("Camera access requires HTTPS or localhost.");
        return;
    }

    if (state.localStream) return;

    if (dom.toggleCameraBtn) dom.toggleCameraBtn.disabled = true;
    setMediaStatus("Requesting camera and microphone...");

    try {
        try {
            state.localStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: true
            });
        } catch (err) {
            // Fallback to video-only if microphone is unavailable
            if (err && (err.name === "NotFoundError" || err.name === "OverconstrainedError")) {
                state.localStream = await navigator.mediaDevices.getUserMedia({
                    video: true,
                    audio: false
                });
            } else {
                throw err;
            }
        }

        if (dom.localVideoEl) {
            dom.localVideoEl.srcObject = state.localStream;
            dom.localVideoEl.play().catch(() => {});
        }

        const hasAudio = state.localStream.getAudioTracks().length > 0;
        setMediaStatus(hasAudio ? "Camera & microphone active" : "Camera active (no microphone)");
        updateMediaControlsUI();
        syncOutgoingMediaCalls();
    } catch (error) {
        console.error("Failed to access camera/microphone:", error);
        setMediaStatus(`Camera error: ${error.message || error.name}`);
        state.localStream = null;
        updateMediaControlsUI();
    } finally {
        if (dom.toggleCameraBtn) dom.toggleCameraBtn.disabled = false;
    }
}

export function stopLocalMedia(notifyPeers = true) {
    if (!state.localStream) {
        updateMediaControlsUI();
        return;
    }

    for (const track of state.localStream.getTracks()) {
        track.stop();
    }
    state.localStream = null;

    if (dom.localVideoEl) {
        dom.localVideoEl.srcObject = null;
    }

    for (const targetId of Array.from(state.outgoingMediaCalls.keys())) {
        removeOutgoingMediaCall(targetId);
    }

    if (notifyPeers && state.peer && state.peer.id) {
        broadcastToOpenPeers({
            type: "camera-stopped",
            peerId: state.peer.id
        });
    }

    setMediaStatus("Camera is off");
    updateMediaControlsUI();
}

export function toggleCamera() {
    if (state.localStream) {
        stopLocalMedia(true);
    } else {
        startLocalMedia();
    }
}

export function toggleMic() {
    if (!state.localStream) return;
    const tracks = state.localStream.getAudioTracks();
    if (tracks.length === 0) return;

    const nextEnabled = !tracks[0].enabled;
    for (const track of tracks) {
        track.enabled = nextEnabled;
    }
    updateMediaControlsUI();
}

export function toggleVideo() {
    if (!state.localStream) return;
    const tracks = state.localStream.getVideoTracks();
    if (tracks.length === 0) return;

    const nextEnabled = !tracks[0].enabled;
    for (const track of tracks) {
        track.enabled = nextEnabled;
    }
    updateMediaControlsUI();
}

// ==========================================
// WEBRTC MEDIA CONNECTIONS
// ==========================================

export function startOutgoingMediaCall(targetPeerId) {
    if (!state.localStream || !state.peer || !state.peer.id || state.peer.disconnected || state.peer.destroyed) return;
    if (!targetPeerId || targetPeerId === state.peer.id) return;
    if (state.outgoingMediaCalls.has(targetPeerId)) return;

    console.log("Starting WebRTC media call to", targetPeerId);
    const call = state.peer.call(targetPeerId, state.localStream, {
        metadata: {
            username: getUsername()
        }
    });

    if (!call) return;

    state.outgoingMediaCalls.set(targetPeerId, call);

    call.on("close", () => {
        if (state.outgoingMediaCalls.get(targetPeerId) === call) {
            state.outgoingMediaCalls.delete(targetPeerId);
        }
    });

    call.on("error", err => {
        console.warn("Outgoing media call error with", targetPeerId, err);
        if (state.outgoingMediaCalls.get(targetPeerId) === call) {
            state.outgoingMediaCalls.delete(targetPeerId);
        }
    });
}

export function handleIncomingCall(call) {
    if (!call || !call.peer) return;

    const remotePeerId = call.peer;
    console.log("Incoming WebRTC media call from", remotePeerId);

    // Close any previous incoming call from this peer
    removeIncomingMediaCall(remotePeerId);

    const cardEl = document.createElement("div");
    cardEl.className = "video-card remote-video-card";
    cardEl.dataset.peerId = remotePeerId;
    cardEl.title = "Click to toggle fullscreen";

    const videoEl = document.createElement("video");
    videoEl.autoplay = true;
    videoEl.playsInline = true;

    const labelEl = document.createElement("span");
    labelEl.className = "video-label";
    const fallbackName = call.metadata && call.metadata.username ? call.metadata.username : null;
    labelEl.textContent = getDisplayNameForPeer(remotePeerId, fallbackName);

    cardEl.appendChild(videoEl);
    cardEl.appendChild(labelEl);

    const info = {
        call,
        cardEl,
        videoEl,
        labelEl,
        fallbackName,
        autoplayMuted: false
    };
    state.incomingMediaCalls.set(remotePeerId, info);

    cardEl.addEventListener("click", () => {
        if (state.incomingMediaCalls.get(remotePeerId) !== info) return;

        if (info.autoplayMuted) {
            videoEl.muted = false;
            info.autoplayMuted = false;
            refreshVideoLabels();
            videoEl.play().catch(() => {});
            if (state.fullscreenPeerId !== remotePeerId) {
                enterVideoFullscreen(remotePeerId);
            }
            return;
        }

        toggleFullscreenPeer(remotePeerId);
    });

    // Answer without a stream (receive-only); our own stream is sent via outgoingMediaCalls
    call.answer();

    call.on("stream", remoteStream => {
        if (state.incomingMediaCalls.get(remotePeerId) !== info) return;

        if (!cardEl.parentElement && dom.videoGridEl) {
            dom.videoGridEl.appendChild(cardEl);
        }

        videoEl.srcObject = remoteStream;
        videoEl.play().catch(() => {
            // Browser blocked autoplay with audio: mute temporarily and let user click to unmute
            videoEl.muted = true;
            info.autoplayMuted = true;
            refreshVideoLabels();
            videoEl.play().catch(() => {});
        });
    });

    call.on("close", () => {
        if (state.incomingMediaCalls.get(remotePeerId) === info) {
            removeIncomingMediaCall(remotePeerId);
        }
    });

    call.on("error", err => {
        console.warn("Incoming media call error from", remotePeerId, err);
        if (state.incomingMediaCalls.get(remotePeerId) === info) {
            removeIncomingMediaCall(remotePeerId);
        }
    });

    if (call.peerConnection) {
        call.peerConnection.addEventListener("iceconnectionstatechange", () => {
            const iceState = call.peerConnection.iceConnectionState;
            if ((iceState === "failed" || iceState === "closed") && state.incomingMediaCalls.get(remotePeerId) === info) {
                removeIncomingMediaCall(remotePeerId);
            }
        });
    }
}

export function removeOutgoingMediaCall(remotePeerId) {
    const call = state.outgoingMediaCalls.get(remotePeerId);
    if (!call) return;
    state.outgoingMediaCalls.delete(remotePeerId);
    try {
        call.close();
    } catch (e) {
        // ignore
    }
}

export function removeIncomingMediaCall(remotePeerId) {
    const info = state.incomingMediaCalls.get(remotePeerId);
    if (!info) return;

    if (state.fullscreenPeerId === remotePeerId) {
        exitVideoFullscreen();
    }

    state.incomingMediaCalls.delete(remotePeerId);
    try {
        info.call.close();
    } catch (e) {
        // ignore
    }
    if (info.videoEl) {
        info.videoEl.srcObject = null;
    }
    if (info.cardEl && info.cardEl.parentElement) {
        info.cardEl.remove();
    }
}

export function cleanupPeerMedia(remotePeerId) {
    removeOutgoingMediaCall(remotePeerId);
    removeIncomingMediaCall(remotePeerId);
}

export function closeAllMediaCalls() {
    if (state.fullscreenPeerId) {
        exitVideoFullscreen();
    }

    for (const remotePeerId of Array.from(state.outgoingMediaCalls.keys())) {
        removeOutgoingMediaCall(remotePeerId);
    }
    for (const remotePeerId of Array.from(state.incomingMediaCalls.keys())) {
        removeIncomingMediaCall(remotePeerId);
    }
}

export function syncOutgoingMediaCalls() {
    const activeIds = getActiveRoomPeerIds();

    // Clean up outgoing calls to peers no longer active in the room
    for (const remotePeerId of Array.from(state.outgoingMediaCalls.keys())) {
        if (!activeIds.has(remotePeerId)) {
            removeOutgoingMediaCall(remotePeerId);
        }
    }

    if (!state.localStream || !state.peer || !state.peer.id || state.peer.disconnected || state.peer.destroyed) {
        return;
    }

    for (const targetId of activeIds) {
        if (!state.outgoingMediaCalls.has(targetId)) {
            startOutgoingMediaCall(targetId);
        }
    }
}

export function pruneLeftPeerMediaFromRoster() {
    if (state.isHost || state.roomUsers.length === 0) return;

    const rosterIds = new Set(state.roomUsers.map(u => u.id));
    for (const remotePeerId of Array.from(state.incomingMediaCalls.keys())) {
        if (!rosterIds.has(remotePeerId)) {
            removeIncomingMediaCall(remotePeerId);
        }
    }
}
