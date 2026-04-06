/**
 * RTMS 認証署名ヘルパー
 * シグナリング/メディアのハンドシェイクで必要な HMAC-SHA256 署名を生成する
 * 署名対象: "${clientId},${rtmsId},${streamId}"
 */
import crypto from 'crypto';

export function generateRTMSSignature(rtmsId, streamId, clientId, clientSecret) {
  const message = `${clientId},${rtmsId},${streamId}`;
  return crypto.createHmac('sha256', clientSecret).update(message).digest('hex');
}
