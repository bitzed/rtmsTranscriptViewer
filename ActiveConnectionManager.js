/**
 * ActiveConnectionManager
 * アクティブな RTMS 接続（RTMSMessageHandler インスタンス）を streamId で管理する
 * RTMSManager がストリームの開始/停止時にこのマネージャーを通じてハンドラを追加/削除する
 */
import { FileLogger } from './utils/FileLogger.js';

export class ActiveConnectionManager {
  constructor() {
    /** @type {Map<string, RTMSMessageHandler>} streamId → ハンドラ */
    this.connections = new Map();
  }

  /** ハンドラを追加 */
  add(streamId, handler) {
    this.connections.set(streamId, handler);
    FileLogger.log(`[ActiveConnectionManager] Added handler for ${handler.rtmsType} ${handler.rtmsId} stream ${streamId}`);
  }

  /** ハンドラを削除 */
  remove(streamId) {
    const handler = this.connections.get(streamId);
    if (handler) {
      this.connections.delete(streamId);
      FileLogger.log(`[ActiveConnectionManager] Removed handler for ${handler.rtmsType} ${handler.rtmsId} stream ${streamId}`);
    }
  }

  /** streamId が存在するか */
  has(streamId) {
    return this.connections.has(streamId);
  }

  /** streamId でハンドラを取得 */
  get(streamId) {
    return this.connections.get(streamId) || null;
  }

  /** 全アクティブ接続を配列で返す */
  getAll() {
    return Array.from(this.connections.values());
  }

  /** 全接続をクリア */
  clear() {
    this.connections.clear();
  }

  /** アクティブ接続数 */
  get size() {
    return this.connections.size;
  }
}

export default ActiveConnectionManager;
