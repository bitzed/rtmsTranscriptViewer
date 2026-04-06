/**
 * RTMSMessageHandler
 * 1つの RTMS ストリーム（1 ミーティング × 1 ストリーム ID）に対する接続を管理する
 * シグナリング WebSocket → メディア WebSocket の接続フローを担当
 */
import { connectToSignalingWebSocket } from './signalingSocket.js';
import {
  getRtmsSessionState,
  getRtmsStreamState,
  getRtmsStopReason,
  getRtmsStatusCode
} from './utils/rtmsEventLookupHelper.js';
import { FileLogger } from './utils/FileLogger.js';

export class RTMSMessageHandler {
  /**
   * @param {string} rtmsId - ミーティング/セッション UUID
   * @param {string} streamId - RTMS ストリーム ID（Webhook payload から取得）
   * @param {string} serverUrls - シグナリングサーバーの WebSocket URL
   * @param {string} clientId - Zoom OAuth Client ID
   * @param {string} clientSecret - Zoom OAuth Client Secret
   * @param {Function} emit - EventEmitter の emit 関数
   * @param {number} mediaTypesFlag - 購読するメディアタイプのビットマスク（transcript = 8）
   * @param {Object} config - RTMSManager から渡される設定オブジェクト
   * @param {string} rtmsType - プロダクトタイプ（'meeting', 'webinar' 等）
   * @param {number|null} startTime - Webhook から取得した開始タイムスタンプ
   */
  constructor(rtmsId, streamId, serverUrls, clientId, clientSecret, emit, mediaTypesFlag = 8, config = {}, rtmsType = 'meeting', startTime = null) {
    this.rtmsId = rtmsId;
    this.rtmsType = rtmsType;
    this.streamId = streamId;
    this.startTime = startTime;
    this.serverUrls = serverUrls;
    this.clientId = clientId;
    this.clientSecret = clientSecret;

    // エラーイベントのリスナーが無い場合でもクラッシュしないよう try-catch でラップ
    this.emit = (eventName, ...args) => {
      if (eventName === 'error') {
        try {
          return emit(eventName, ...args);
        } catch (eventError) {
          const sourceError = args[0];
          const errorText = sourceError && typeof sourceError.toShortString === 'function'
            ? sourceError.toShortString()
            : (sourceError?.message || String(sourceError || eventError));
          FileLogger.error(`[RTMSManager] Unhandled error event (no error listener): ${errorText}`);
          return false;
        }
      }
      return emit(eventName, ...args);
    };

    this.mediaTypesFlag = mediaTypesFlag;
    this.config = config;
    /** true の間は切断時に自動再接続を試みる */
    this.shouldReconnect = true;
    /** シグナリング WebSocket の接続状態 */
    this.signaling = { socket: null, state: 'connecting', lastKeepAlive: null };
    this._signalingReconnectTimer = null;
    this._signalingHandshakeInFlight = false;

    // Split モード: 各メディアタイプが専用のソケットを持つ
    this.media = {};

    this._firstPacketTimestamp = null;
    this._lastPacketTimestamp = null;
    this.mediaConfig = {};
    this.pingRtt = -1;

    // シグナリングサーバーに接続開始
    this.connect();
  }

  setPingRtt(rtt) {
    this.pingRtt = rtt;
  }

  get firstPacketTimestamp() {
    return this._firstPacketTimestamp;
  }

  get lastPacketTimestamp() {
    return this._lastPacketTimestamp;
  }

  setFirstPacketTimestamp(ts) {
    if (this._firstPacketTimestamp === null) {
      this._firstPacketTimestamp = ts;
    }
  }

  updateLastPacketTimestamp(ts) {
    this._lastPacketTimestamp = ts;
  }

  /** シグナリング WebSocket への接続を開始 */
  connect() {
    FileLogger.log(`[Handler:${this.streamId.slice(-8)}] Starting for ${this.rtmsType} ${this.rtmsId}`);
    connectToSignalingWebSocket(
      this.rtmsId,
      this.streamId,
      this.serverUrls,
      this,
      this.clientId,
      this.clientSecret,
      (...args) => this.emit(...args),
      this.mediaTypesFlag
    );
  }

  /** 接続を停止し全ソケットを閉じる */
  stop() {
    FileLogger.log(`[Handler:${this.streamId.slice(-8)}] Stopping for ${this.rtmsType} ${this.rtmsId}`);
    this.shouldReconnect = false;
    this._lastPacketTimestamp = Date.now();

    if (this._signalingReconnectTimer) {
      clearTimeout(this._signalingReconnectTimer);
      this._signalingReconnectTimer = null;
    }

    if (this.signaling.socket) {
      this.signaling.socket.close();
    }

    // 全メディアソケットを閉じる
    if (this.media && typeof this.media === 'object') {
      Object.values(this.media).forEach(m => {
        if (m && m.socket) m.socket.close();
      });
    }
  }

  getActiveConnections() {
    return [this];
  }
}
