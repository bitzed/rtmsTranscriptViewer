/**
 * RTMSConfigHelper
 * RTMSManager の設定をデフォルト値とマージし、レガシー形式を正規化するヘルパー
 *
 * 認証情報の2つの形式をサポート:
 *   1. ショートハンド: { clientId, clientSecret, secretToken }
 *   2. プロダクト別: { credentials: { meeting: {...} } }
 */
export class RTMSConfigHelper {
  /** デフォルト設定値 */
  static get DEFAULTS() {
    return {
      // メディアタイプ（transcript = 8）
      mediaTypes: 8,

      // ストリーム履歴の最大保持数
      maxStreamHistorySize: 100,

      // ログレベル（'off' でコンソール出力なし）
      logging: 'off',

      // プロダクト別の認証情報
      credentials: {
        meeting: { clientId: null, clientSecret: null, secretToken: null },
        webinar: { clientId: null, clientSecret: null, secretToken: null },
      },

      // Transcript のメディアパラメータ
      mediaParams: {
        transcript: {
          contentType: 5, // MEDIA_CONTENT_TYPE_TEXT
          language: 9,    // LANGUAGE_ID_ENGLISH（デフォルト）
        }
      }
    };
  }

  /**
   * ユーザー設定を正規化する
   * ショートハンド認証情報の展開、レガシーキー名の変換を行う
   * @param {Object} userConfig
   * @returns {Object} 正規化された設定
   */
  static normalize(userConfig = {}) {
    const normalized = { ...userConfig };

    // ショートハンド形式: トップレベルの clientId を credentials.meeting に展開
    if (userConfig.clientId && !userConfig.credentials) {
      normalized.credentials = {
        meeting: {
          clientId: userConfig.clientId,
          clientSecret: userConfig.clientSecret,
          secretToken: userConfig.secretToken
        },
      };
      delete normalized.clientId;
      delete normalized.clientSecret;
      delete normalized.secretToken;
    }

    // レガシーキー名の変換
    if (normalized.credentials) {
      const creds = normalized.credentials;

      // zoomSecretToken → secretToken（後方互換）
      if (creds.meeting?.zoomSecretToken && !creds.meeting.secretToken) {
        creds.meeting.secretToken = creds.meeting.zoomSecretToken;
        delete creds.meeting.zoomSecretToken;
      }
    }

    // mediaTypesFlag → mediaTypes（レガシー互換）
    if (normalized.mediaTypesFlag != null && normalized.mediaTypes == null) {
      normalized.mediaTypes = normalized.mediaTypesFlag;
    }
    delete normalized.mediaTypesFlag;

    // 廃止された mediaSocketConnectionMode を削除
    delete normalized.mediaSocketConnectionMode;

    return normalized;
  }

  /**
   * ユーザー設定をデフォルトとディープマージする
   * @param {Object} userConfig
   * @returns {Object} マージ済みの設定
   */
  static merge(userConfig = {}) {
    const normalized = this.normalize(userConfig);
    return this.deepMerge(this.DEFAULTS, normalized);
  }

  /**
   * プロダクトタイプに応じた認証情報を取得する
   * @param {string} productType - 'meeting' | 'webinar'
   * @param {Object} config - マージ済み設定
   * @returns {Object} { clientId, clientSecret, secretToken }
   */
  static getCredentialsForProduct(productType, config) {
    const creds = config.credentials?.[productType];
    if (creds?.clientId) {
      return creds;
    }

    // meeting の認証情報にフォールバック
    if (config.credentials?.meeting?.clientId) {
      return config.credentials.meeting;
    }

    throw new Error(`[RTMSManager] No credentials found for product: ${productType}`);
  }

  /** オブジェクトのディープマージ（source の値が target を上書き） */
  static deepMerge(target, source) {
    const output = { ...target };
    if (this.isObject(target) && this.isObject(source)) {
      Object.keys(source).forEach((key) => {
        if (this.isObject(source[key])) {
          if (!(key in target)) {
            Object.assign(output, { [key]: source[key] });
          } else {
            output[key] = this.deepMerge(target[key], source[key]);
          }
        } else {
          Object.assign(output, { [key]: source[key] });
        }
      });
    }
    return output;
  }

  static isObject(item) {
    return (item && typeof item === 'object' && !Array.isArray(item));
  }
}

export default RTMSConfigHelper;
