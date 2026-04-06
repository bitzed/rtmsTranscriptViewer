/**
 * メディアソケットのメッセージハンドラ
 * RTMS メディア WebSocket から受信したメッセージを種別ごとに処理する
 * このサンプルでは transcript (msg_type: 17) のみ対応
 */
import { processTranscript } from './processors/transcriptProcessor.js';
import { FileLogger } from './utils/FileLogger.js';
import { RTMSError } from './utils/RTMSError.js';

/** Keep-Alive 応答用の再利用オブジェクト（GC 負荷軽減） */
const keepAliveResponse = { msg_type: 13, timestamp: 0 };

/**
 * メディア WebSocket から届いたメッセージを処理する
 * @param {Buffer} data - WebSocket メッセージ（JSON）
 * @param {Object} ctx - 接続コンテキスト（conn, mediaWs, signalingSocket 等）
 */
export function handleMediaMessage(data, {
  conn,
  mediaWs,
  signalingSocket,
  meetingUuid,
  streamId,
  mediaType,
  emit
}) {
  try {
    const msg = JSON.parse(data.toString());

    switch (msg.msg_type) {

      // データハンドシェイク応答 — メディア接続の認証結果
      case 4: // DATA_HAND_SHAKE_RESP
        FileLogger.log(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Handshake response (${mediaType}): status=${msg.status_code}`);
        FileLogger.debug(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Handshake full response (${mediaType}): ${JSON.stringify(msg, null, 2)}`);

        if (msg.status_code === 0) {
          // ハンドシェイク成功 — シグナリングソケットに通知
          signalingSocket.send(JSON.stringify({
            msg_type: 7,
            rtms_stream_id: streamId
          }));

          if (mediaType && conn.media[mediaType]) {
            conn.media[mediaType].state = 'streaming';
          }
        } else {
          // ハンドシェイク失敗 — RTMSError を生成して emit
          const error = RTMSError.fromZoomStatus(msg.status_code, {
            meetingId: meetingUuid,
            streamId
          });
          FileLogger.error(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] ${error.toShortString()}`);

          // 認証系エラーはリトライしない
          if (['auth', 'security', 'request', 'meeting', 'stream'].includes(error.category)) {
            conn.shouldReconnect = false;
          }

          emit('error', error);
        }
        break;

      // Keep-Alive リクエスト — サーバーとの接続維持
      case 12: // KEEP_ALIVE_REQ
        if (mediaType && conn.media[mediaType]) {
          conn.media[mediaType].lastKeepAlive = Date.now();
        }
        keepAliveResponse.timestamp = msg.timestamp;
        mediaWs.send(JSON.stringify(keepAliveResponse));
        break;

      // Transcript データ受信
      case 17: // TRANSCRIPT
        if (msg.content?.data) {
          FileLogger.debug(`[Media] [${conn.rtmsType},${meetingUuid},${streamId}] Raw transcript msg.content: ${JSON.stringify(msg.content)}`);
          const { user_id, user_name, data: transcriptData, timestamp, start_time, end_time, language, attribute } = msg.content;

          processTranscript({
            text: transcriptData,
            userId: user_id,
            userName: user_name,
            timestamp,
            meetingId: meetingUuid,
            streamId,
            productType: conn.rtmsType,
            startTime: start_time,
            endTime: end_time,
            language,
            attribute
          }, emit);
        }
        break;

      default:
        break;
    }
  } catch (err) {
    FileLogger.error(`[Media] Failed to parse message: ${err.message}`);
  }
}
