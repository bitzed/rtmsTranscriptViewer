/**
 * Transcript データを処理して 'transcript' イベントとして emit する
 * eventData には text, userId, userName, timestamp, language 等が含まれる
 */
export function processTranscript(eventData, emit) {
  eventData.type = 'transcript';
  emit('transcript', eventData);
}
