/**
 * メディア WebSocket 接続管理
 * シグナリング接続確立後、メディアタイプ別の WebSocket を作成しデータを受信する
 * Split モード: 各メディアタイプ（ここでは transcript のみ）が専用の WebSocket を持つ
 */
import WebSocket from 'ws';
import { generateRTMSSignature } from './utils/signatureHelper.js';
import { handleMediaMessage } from './mediaSocketMessageHandler.js';
import { FileLogger } from './utils/FileLogger.js';

/**
 * メディア WebSocket に接続してハンドシェイクを行う
 * @param {string} mediaUrl - メディアサーバーの WebSocket URL
 * @param {string} meetingUuid - ミーティング UUID
 * @param {string} streamId - RTMS ストリーム ID
 * @param {WebSocket} signalingSocket - シグナリングソケット（参照用）
 * @param {Object} conn - 接続オブジェクト（RTMSMessageHandler インスタンス）
 * @param {string} clientId - Zoom Client ID
 * @param {string} clientSecret - Zoom Client Secret
 * @param {string} mediaType - メディアタイプ名（'transcript'）
 * @param {number} mediaTypeFlag - メディアタイプのビットフラグ（transcript = 8）
 * @param {Function} emit - イベント発火関数
 */
export function connectToMediaWebSocket(
  mediaUrl,
  meetingUuid,
  streamId,
  signalingSocket,
  conn,
  clientId,
  clientSecret,
  mediaType,
  mediaTypeFlag,
  emit
) {
  FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Connecting ${mediaType} socket to ${mediaUrl}...`);

  const mediaWs = new WebSocket(mediaUrl);

  // メディアタイプごとの接続状態を管理するオブジェクト
  const mediaObj = conn.media[mediaType] || { socket: null, state: 'idle', url: mediaUrl };
  if (!conn.media[mediaType]) conn.media[mediaType] = mediaObj;

  mediaObj.socket = mediaWs;
  mediaObj.state = 'connecting';
  mediaObj.url = mediaUrl;
  mediaObj.mediaTypeFlag = mediaTypeFlag;

  mediaWs.on('open', () => {
    // RTMS が既に停止されていたら接続を閉じる
    if (!conn.shouldReconnect) {
      FileLogger.warn(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Aborting open: RTMS stopped`);
      mediaWs.close();
      return;
    }

    // HMAC-SHA256 署名を生成してハンドシェイクメッセージを送信
    FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Generating signature for ${mediaType} handshake`);
    const signature = generateRTMSSignature(meetingUuid, streamId, clientId, clientSecret);

    // conn.config.mediaParams にはユーザー指定の transcript パラメータが入っている
    const mediaParams = conn.config?.mediaParams || {
      transcript: { content_type: 5 }
    };

    /**
     * DATA_HAND_SHAKE_REQ (msg_type: 3)
     * メディア接続の認証リクエスト。media_type でどのメディアか、
     * media_params で codec やフォーマットを指定する
     */
    const handshakeMsg = {
      msg_type: 3,
      protocol_version: 1,
      meeting_uuid: meetingUuid,
      rtms_stream_id: streamId,
      signature,
      media_type: mediaTypeFlag,
      payload_encryption: false,
      media_params: mediaParams
    };
    FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] ${mediaType} handshake payload: ${JSON.stringify(handshakeMsg, null, 2)}`);

    conn.mediaConfig = handshakeMsg.media_params;
    mediaWs.send(JSON.stringify(handshakeMsg));
    mediaObj.state = 'authenticated';
  });

  // メッセージ受信 — mediaSocketMessageHandler に委譲
  mediaWs.on('message', (data) => {
    handleMediaMessage(data, {
      conn,
      mediaWs,
      signalingSocket,
      meetingUuid,
      streamId,
      mediaType,
      emit
    });
  });

  // 切断時 — 条件を満たせば自動再接続
  mediaWs.on('close', async () => {
    FileLogger.warn(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] ${mediaType} socket closed`);
    mediaObj.state = 'closed';

    if (!conn.shouldReconnect) {
      FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Not reconnecting — RTMS was stopped.`);
      return;
    }

    // シグナリング接続が生きていれば 3 秒後にメディアだけ再接続
    if (
      conn.signaling.state === 'ready' &&
      conn.signaling.socket?.readyState === WebSocket.OPEN
    ) {
      FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Reconnecting in 3s...`);
      setTimeout(() => {
        connectToMediaWebSocket(
          mediaObj.url, meetingUuid, streamId, conn.signaling.socket,
          conn, clientId, clientSecret, mediaType, mediaObj.mediaTypeFlag, emit
        );
      }, 3000);
    } else {
      // シグナリングも落ちていたら全体を再接続
      FileLogger.warn(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Signaling not ready. Restarting both sockets...`);
      conn.connect();
    }
  });

  mediaWs.on('error', (err) => {
    FileLogger.error(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] ${mediaType} socket error: ${err.message}`);
    mediaObj.state = 'error';
  });
}
