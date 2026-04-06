/**
 * シグナリングソケットのメッセージハンドラ
 * RTMS シグナリング WebSocket から受信したメッセージを処理し、
 * メディア WebSocket の接続やイベント通知を行う
 */
import WebSocket from 'ws';
import {
  getRtmsSessionState,
  getRtmsStreamState,
  getRtmsStopReason
} from './utils/rtmsEventLookupHelper.js';
import { connectToMediaWebSocket } from './mediaSocket.js';
import { FileLogger } from './utils/FileLogger.js';
import { RTMSFlagHelper, TYPE_FLAGS } from './utils/RTMSFlagHelper.js';
import { RTMSError } from './utils/RTMSError.js';

/**
 * シグナリング WebSocket のメッセージを処理する
 * @param {Buffer} data - 受信メッセージ
 * @param {string} meetingUuid - ミーティング UUID
 * @param {string} streamId - RTMS ストリーム ID
 * @param {WebSocket} signalingWs - シグナリング WebSocket インスタンス
 * @param {Object} conn - RTMSMessageHandler インスタンス
 * @param {Function} emit - イベント発火関数
 * @param {number} mediaTypesFlag - 購読メディアタイプのビットマスク
 * @param {string} clientId - Zoom Client ID
 * @param {string} clientSecret - Zoom Client Secret
 */
export function handleSignalingMessage(data, meetingUuid, streamId, signalingWs, conn, emit, mediaTypesFlag, clientId, clientSecret) {

  let msg;
  try {
    msg = JSON.parse(data.toString());
  } catch (err) {
    FileLogger.warn(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Invalid JSON message: ${data.toString()}`);
    return;
  }

  switch (msg.msg_type) {
    /**
     * msg_type: 2 — シグナリングハンドシェイク応答
     * 認証成功時にメディアサーバー URL が返され、メディア WebSocket の接続を開始する
     */
    case 2: // SIGNALING_HAND_SHAKE_RESP
      FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Handshake response for ${conn.rtmsType} ${meetingUuid}`);
      conn._signalingHandshakeInFlight = false;

      if (msg.status_code === 0) {
        const mediaUrl = msg.media_server?.server_urls?.all;
        const hostname = new URL(mediaUrl).hostname;
        const countryCode = hostname.split('.').slice(-3, -2)[0] || 'unknown';
        FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Handshake OK. Media URL: ${mediaUrl} (Server: ${countryCode.toUpperCase()})`);
        conn.signaling.state = 'ready';

        if (!conn.media) conn.media = {};

        // サーバーが提供するメディアタイプとリクエストの交差を計算
        const effectiveFlags = RTMSFlagHelper.calculateEffectiveFlags(mediaTypesFlag, msg.media_server?.server_urls);

        FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Requested media: ${mediaTypesFlag}, available: ${effectiveFlags}`);

        // Split モード: メディアタイプごとに専用 WebSocket を接続
        for (const [type, flag] of Object.entries(TYPE_FLAGS)) {
          if (effectiveFlags & flag) {
            const typeUrl = msg.media_server?.server_urls?.[type] || mediaUrl;
            FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Connecting ${type} media socket`);
            connectToMediaWebSocket(
              typeUrl, meetingUuid, streamId, signalingWs, conn,
              clientId, clientSecret, type, flag, emit
            );
          }
        }

        // シグナリングイベント（参加者入退室、アクティブスピーカー等）の購読
        const subscribePayload = {
          msg_type: 5,
          events: [
            { event_type: 2, subscribe: true }, // ACTIVE_SPEAKER_CHANGE
            { event_type: 3, subscribe: true }, // PARTICIPANT_JOIN
            { event_type: 4, subscribe: true }  // PARTICIPANT_LEAVE
          ]
        };
        FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Subscribing to events`);
        signalingWs.send(JSON.stringify(subscribePayload));

      } else {
        // ハンドシェイク失敗
        const error = RTMSError.fromZoomStatus(msg.status_code, { meetingId: meetingUuid, streamId });
        FileLogger.error(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] ${error.toShortString()}`);

        if (['auth', 'security', 'request', 'meeting', 'stream'].includes(error.category)) {
          conn.shouldReconnect = false;
        }
        emit('error', error);
      }
      break;

    /**
     * msg_type: 6 — イベント通知
     * 参加者の入退室、アクティブスピーカー変更、画面共有開始/停止など
     */
    case 6: // Events
      if (msg.event) {
        switch (msg.event.event_type) {
          case 1: // FIRST_PACKET_TIMESTAMP — 最初のメディアパケット受信時刻
            FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] FIRST_PACKET_TIMESTAMP: ${msg.event.timestamp}`);
            conn.setFirstPacketTimestamp(msg.event.timestamp);
            break;
          case 2: // ACTIVE_SPEAKER_CHANGE
            FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] ACTIVE_SPEAKER: ${msg.event.user_name} (ID: ${msg.event.user_id})`);
            break;
          case 3: // PARTICIPANT_JOIN
            if (msg.event.participants && Array.isArray(msg.event.participants)) {
              msg.event.participants.forEach(p => {
                FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] JOIN: ${p.user_name || 'Unknown'}`);
              });
            } else {
              FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] JOIN: ${msg.event.user_name || 'Unknown'}`);
            }
            break;
          case 4: // PARTICIPANT_LEAVE
            if (msg.event.participants && Array.isArray(msg.event.participants)) {
              msg.event.participants.forEach(p => {
                FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] LEAVE: ${p.user_name || 'Unknown'}`);
              });
            } else {
              FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] LEAVE: ${msg.event.user_name || 'Unknown'}`);
            }
            break;
          default:
            FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Unknown event_type: ${msg.event.event_type}`);
        }
      }

      emit('event', {
        type: 'event',
        eventType: msg.event.event_type,
        data: msg.event,
        meetingId: meetingUuid,
        streamId,
        productType: conn.rtmsType || 'meeting',
        timestamp: msg.event.timestamp || Date.now()
      });
      break;

    /**
     * msg_type: 8 — ストリーム状態変更
     * ACTIVE, TERMINATED 等。ミーティング終了時のクリーンアップもここで行う
     */
    case 8: // Stream State changed
      FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Stream state: ${getRtmsStreamState(msg.state)}, reason: ${getRtmsStopReason(msg.reason)}`);

      // ミーティング終了 (reason: 6, state: 4) — 全ソケットをクリーンアップ
      if (msg.reason === 6 && msg.state === 4) {
        FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Meeting ended, cleaning up`);

        if (conn) {
          conn.shouldReconnect = false;

          if (conn.signaling) {
            conn.signaling.state = 'closed';
            const ws = conn.signaling.socket;
            if (ws && typeof ws.close === 'function') {
              if (ws.readyState === WebSocket.CONNECTING) {
                ws.once('open', () => ws.close());
              } else {
                ws.close();
              }
            }
          }

          if (conn.media) {
            Object.values(conn.media).forEach(m => {
              if (!m || typeof m !== 'object') return;
              const ws = m.socket || m;
              if (ws && typeof ws.close === 'function') {
                if (ws.readyState === WebSocket.CONNECTING) {
                  ws.once('open', () => ws.close());
                } else {
                  ws.close();
                }
              }
            });
          }
        }
      }

      emit('stream_state_changed', {
        type: 'stream_state_changed',
        state: msg.state,
        reason: msg.reason,
        data: msg,
        meetingId: meetingUuid,
        streamId,
        productType: conn.rtmsType || 'meeting',
        timestamp: Date.now()
      });
      break;

    /**
     * msg_type: 9 — セッション状態変更
     */
    case 9: // Session State Changed
      FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Session state: ${getRtmsSessionState(msg.state)}, stop_reason: ${getRtmsStopReason(msg.stop_reason)}`);

      emit('session_state_changed', {
        type: 'session_state_changed',
        state: msg.state,
        stopReason: msg.stop_reason,
        data: msg,
        meetingId: meetingUuid,
        streamId,
        productType: conn.rtmsType || 'meeting',
        timestamp: Date.now()
      });
      break;

    /**
     * msg_type: 12 — Keep-Alive リクエスト（シグナリング用）
     */
    case 12: // KEEP_ALIVE_REQ
      conn.signaling.lastKeepAlive = Date.now();
      signalingWs.send(JSON.stringify({
        msg_type: 13,
        timestamp: msg.timestamp
      }));
      break;

    default:
      FileLogger.log(`[Signaling] [${conn.rtmsType},${meetingUuid},${streamId}] Unhandled msg_type: ${msg.msg_type}`);
      break;
  }
}
