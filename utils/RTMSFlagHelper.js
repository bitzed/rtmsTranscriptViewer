/**
 * RTMSFlagHelper
 * メディアタイプのビットフラグを管理するユーティリティ
 * サーバーが提供するメディアタイプとリクエストの交差を計算する
 */

/** メディアタイプとビットフラグの対応（transcript のみ） */
export const TYPE_FLAGS = {
  transcript: 8,
};

export class RTMSFlagHelper {
  /**
   * リクエストしたメディアフラグとサーバーが提供する URL から
   * 実際に接続すべきメディアタイプのフラグを計算する
   *
   * @param {number} requestedFlags - リクエストしたメディアタイプフラグ
   * @param {Object} serverUrls - シグナリング応答の server_urls オブジェクト
   * @returns {number} 実効フラグ
   */
  static calculateEffectiveFlags(requestedFlags, serverUrls = {}) {
    // 個別指定の場合はそのまま返す
    let effectiveFlags = 0;
    for (const [type, flag] of Object.entries(TYPE_FLAGS)) {
      if ((requestedFlags & flag) && serverUrls[type]) {
        effectiveFlags |= flag;
      }
    }
    return effectiveFlags;
  }
}
