/**
 * RTMSManager
 * Zoom RTMS (Realtime Media Streams) への接続を管理するシングルトンクラス
 * EventEmitter を継承し、transcript 等のイベントを標準的なインターフェースで提供する
 *
 * 使い方:
 *   await RTMSManager.init({ credentials: {...}, mediaTypes: RTMSManager.MEDIA.TRANSCRIPT });
 *   RTMSManager.on('transcript', (payload) => { ... });
 */
import { EventEmitter } from 'events';
import { RTMSMessageHandler } from './RTMSMessageHandler.js';
import { ActiveConnectionManager } from './ActiveConnectionManager.js';
import { RTMS_MEDIA_PARAMS } from './utils/rtmsMediaParams.js';
import { RTMSConfigHelper } from './utils/RTMSConfigHelper.js';
import { FileLogger } from './utils/FileLogger.js';
import { RTMSError } from './utils/RTMSError.js';
import { redactSecrets } from './utils/redactSecrets.js';

/**
 * メディアタイプ定数
 * このサンプルでは TRANSCRIPT のみ使用
 */
const MEDIA = Object.freeze({
  TRANSCRIPT: 8,
});

export class RTMSManager extends EventEmitter {
  /** @type {RTMSManager} シングルトンインスタンス */
  static #instance = null;

  /**
   * シングルトンインスタンスを取得する
   * init() が呼ばれていない場合はエラーをスロー
   */
  static get instance() {
    if (!RTMSManager.#instance) {
      throw RTMSError.fromCode('NOT_INITIALIZED');
    }
    return RTMSManager.#instance;
  }

  /**
   * Webhook イベントをシングルトンに転送するプロキシ
   * index.js から RTMSManager.handleEvent(event, payload) で呼ばれる
   */
  static handleEvent(event, ...args) {
    try {
      RTMSManager.instance.emit(event, ...args);
    } catch (e) {
      FileLogger.error(`RTMSManager.handleEvent: ${e.message}`);
    }
  }

  /** イベントリスナー登録のプロキシ */
  static on(event, handler) {
    if (RTMSManager.#instance) {
      RTMSManager.instance.on(event, handler);
    } else {
      throw RTMSError.fromCode('NOT_INITIALIZED');
    }
  }

  /** RTMS Manager を停止する */
  static async stop() {
    return RTMSManager.instance.stop();
  }

  /** メディアタイプ定数へのアクセサ */
  static get MEDIA() {
    return MEDIA;
  }

  /**
   * RTMS メディアパラメータ定数（Zoom ドキュメント準拠）
   * transcript の content_type, language 等の指定に使う
   */
  static get MEDIA_PARAMS() {
    return RTMS_MEDIA_PARAMS;
  }

  /** 設定オブジェクトからシークレット値をマスクして返す（ログ出力用） */
  static redactSecrets(obj) {
    return redactSecrets(obj);
  }

  /**
   * RTMSManager を初期化する（1回のみ。2回目以降は既存インスタンスを返す）
   * init() 完了後は自動的に start() される
   *
   * @param {Object} options - 設定オプション
   * @param {Object} options.credentials - Zoom アプリの認証情報
   * @param {number} [options.mediaTypes=8] - 購読するメディアタイプ（TRANSCRIPT = 8）
   * @param {string} [options.logging='off'] - ログレベル: 'off'|'error'|'warn'|'info'|'debug'
   * @returns {Promise<RTMSManager>}
   */
  static async init(options = {}) {
    if (RTMSManager.#instance) {
      (RTMSManager.#instance.logger || FileLogger).warn('[RTMSManager] Already initialized. Returning existing instance.');
      return RTMSManager.#instance;
    }

    // ユーザー設定をデフォルトとマージ（RTMSConfigHelper が正規化を担当）
    const config = RTMSConfigHelper.merge(options);

    // ログレベルの設定
    if (config.logging && config.logging !== 'off') {
      FileLogger.setLevel(config.logging);
    } else if (!options.logger) {
      FileLogger.setLevel('off');
    }

    // 認証情報を内部形式にフラット化
    const meetingCreds = config.credentials.meeting || {};

    /**
     * internalConfig: 内部モジュール（RTMSMessageHandler 等）に渡す設定
     * camelCase → snake_case 変換や、Zoom API が期待するフィールド名への変換を行う
     */
    const internalConfig = {
      ...config,
      clientId: meetingCreds.clientId,
      clientSecret: meetingCreds.clientSecret,
      secretToken: meetingCreds.secretToken,
      // mediaTypes を内部ハンドラ用の mediaTypesFlag にマッピング
      mediaTypesFlag: config.mediaTypes,
      // mediaParams を Zoom RTMS WebSocket が期待する snake_case 形式に変換
      mediaParams: {
        transcript: {
          content_type: config.mediaParams.transcript.contentType,
          // Zoom RTMS docs ではフィールド名は "src_language"（"language" ではない）
          src_language: config.mediaParams.transcript.language,
          // enable_lid: false で自動言語検出を無効にし src_language を強制する
          enable_lid: config.mediaParams.transcript.enableLid ?? true
        }
      }
    };

    RTMSManager.#instance = new RTMSManager({
      config: internalConfig,
      logger: options.logger || FileLogger
    });

    // init 完了と同時に start — Webhook イベントを即座に処理できる状態にする
    await RTMSManager.#instance.start();

    return RTMSManager.#instance;
  }

  constructor(options = {}) {
    super();
    this.config = options.config || {};
    this.logger = options.logger || FileLogger;
    this._state = 'INITIALIZED';
    /** アクティブな RTMS 接続を管理する */
    this.connectionManager = new ActiveConnectionManager();
    /** 終了したストリームの履歴（LRU） */
    this.streamHistory = new Map();
    this.streamHistoryAccessOrder = [];

    // エラーイベントのデフォルトリスナー
    this.on('error', (error) => {
      const errorText = error && typeof error.toShortString === 'function'
        ? error.toShortString()
        : (error?.message || String(error));
      this.logger.error(`[RTMSManager] ${errorText}`);
    });

    // --- RTMS ライフサイクルイベントハンドラ ---
    // meeting.rtms_started → シグナリング接続を開始
    this.on('meeting.rtms_started', (payload) => {
      const { meeting_uuid, rtms_stream_id, server_urls, event_ts } = payload;
      const creds = RTMSConfigHelper.getCredentialsForProduct('meeting', this.config);
      this.onStreamStart(meeting_uuid, 'meeting', rtms_stream_id, server_urls, creds, event_ts);
    });

    this.on('webinar.rtms_started', (payload) => {
      const { webinar_uuid, rtms_stream_id, server_urls, event_ts } = payload;
      const creds = RTMSConfigHelper.getCredentialsForProduct('webinar', this.config);
      this.onStreamStart(webinar_uuid, 'webinar', rtms_stream_id, server_urls, creds, event_ts);
    });

    // meeting.rtms_stopped → 接続をクリーンアップ
    this.on('meeting.rtms_stopped', (payload) => {
      this.onStreamStop(payload.rtms_stream_id);
    });

    this.on('webinar.rtms_stopped', (payload) => {
      this.onStreamStop(payload.rtms_stream_id);
    });

    this.start = this.start.bind(this);
    this.stop = this.stop.bind(this);
  }

  /** RTMS Manager を開始状態にする（イベント受付を有効化） */
  async start() {
    if (this._state === 'STARTED') {
      this.logger.warn('[RTMSManager] Manager already started.');
      return;
    }
    this._state = 'STARTED';
    this.logger.info(`[RTMSManager] Ready - feed RTMS events via emit(event, payload)`);
    return Promise.resolve();
  }

  /** 全接続を停止して Manager を停止状態にする */
  stop() {
    return new Promise((resolve) => {
      if (this._state !== 'STARTED') {
        this.logger.warn('[RTMSManager] Manager not started.');
        resolve();
        return;
      }

      const handlers = this.connectionManager.getAll();
      for (const handler of handlers) {
        this.logger.info(`[RTMSManager] Stopping ${handler.rtmsType} ${handler.rtmsId}`);
        handler.stop();
      }
      this.connectionManager.clear();
      this.logger.info('[RTMSManager] Stopped');
      this._state = 'STOPPED';
      resolve();
    });
  }

  /**
   * RTMS ストリーム開始時の処理
   * RTMSMessageHandler を作成してシグナリング接続を開始する
   */
  onStreamStart(rtmsId, rtmsType, streamId, serverUrls, creds, startTime = null) {
    if (this.connectionManager.has(streamId)) {
      this.logger.warn(`[RTMSManager] Duplicate stream ID ${streamId} for ${rtmsType} ${rtmsId}`);
      return true;
    }

    this.logger.info(`[RTMSManager] Starting ${rtmsType} ${rtmsId} stream ${streamId}`);

    const handler = new RTMSMessageHandler(
      rtmsId, streamId, serverUrls,
      creds.clientId, creds.clientSecret,
      this.emit.bind(this),
      this.config.mediaTypesFlag,
      this.config,
      rtmsType,
      startTime
    );
    this.connectionManager.add(streamId, handler);
    return false;
  }

  /**
   * RTMS ストリーム停止時の処理
   * ハンドラを停止し、ストリーム情報を履歴にアーカイブする
   */
  onStreamStop(streamId) {
    const handler = this.connectionManager.get(streamId);
    if (handler) {
      this.logger.info(`[RTMSManager] Stopping ${handler.rtmsType} ${handler.rtmsId} stream ${streamId}`);
      handler.stop();

      // ストリーム情報を履歴に保存（LRU で古いものから削除）
      RTMSManager.archiveStream(streamId, {
        firstPacketTimestamp: handler.firstPacketTimestamp,
        lastPacketTimestamp: handler.lastPacketTimestamp,
        startTime: handler.startTime,
        endTime: Date.now(),
        rtmsId: handler.rtmsId,
        rtmsType: handler.rtmsType,
        streamId: handler.streamId,
      });

      this.connectionManager.remove(streamId);
    } else {
      this.logger.warn(`[RTMSManager] No handler found for streamId ${streamId}`);
    }
  }

  getActiveConnections() {
    return this.connectionManager.getAll();
  }

  /** ストリーム情報を LRU 履歴にアーカイブ */
  static archiveStream(streamId, data) {
    if (!RTMSManager.#instance) return;
    const instance = RTMSManager.instance;
    const maxSize = instance.config.maxStreamHistorySize || 100;

    data.archivedAt = Date.now();
    instance.streamHistory.set(streamId, data);
    instance.streamHistoryAccessOrder.push(streamId);

    // LRU: サイズ上限を超えたら古いものから削除
    if (instance.streamHistory.size > maxSize) {
      const entriesToRemove = instance.streamHistory.size - maxSize;
      for (let i = 0; i < entriesToRemove; i++) {
        const oldestStreamId = instance.streamHistoryAccessOrder.shift();
        if (oldestStreamId) {
          instance.streamHistory.delete(oldestStreamId);
        }
      }
    }
  }
}

export default RTMSManager;
