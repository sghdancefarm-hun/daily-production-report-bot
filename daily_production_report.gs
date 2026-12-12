/**
 * 일일 생산량 보고 -> 텔레그램 (Google Apps Script)
 *
 * 설치: 시트 메뉴 확장 프로그램 > Apps Script 에 이 코드를 붙여넣기
 * 비밀값: 프로젝트 설정(톱니바퀴) > 스크립트 속성에 아래 2개를 추가 (코드에 직접 적지 않는다)
 *   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
 * 실행 순서: testSend (즉시 1회 테스트) -> installTrigger (매일 자동 전송 등록)
 */
const CONFIG = {
  SHEET_NAME: '일일입력',
  TIMEZONE: 'Asia/Seoul',
  REPORT_HOUR: 18,      // 매일 이 시각(0~23)에 전송. 트리거 특성상 해당 시각 전후 약 15분 오차
  REPORT_MINUTE: 30,
  TARGET: 'today',      // 'today': 오늘 데이터 보고, 'yesterday': 어제 데이터 보고(아침 전송용)
  SKIP_WEEKENDS: true,  // true면 토/일에는 전송하지 않음
  TOP_N: 3,             // 상위 품목 개수
  SKIP_HOLIDAYS: true,  // true면 대한민국 공휴일(대체공휴일 포함)에는 전송하지 않음
  // 구글 공개 '대한민국 공휴일' 캘린더(인증 불필요). 회사 자체 휴무일은 아래에 yyyy-mm-dd로 추가
  HOLIDAY_ICS: 'https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics',
  EXTRA_OFF_DAYS: [],   // 예: ['2026-12-31', '2027-01-04']
};
// 일일입력 시트 열 위치 (0부터): A일자 B브랜드 C분류 D품목명 E옵션 F생산 G계획 H불량 I양품
const COL = { DATE: 0, BRAND: 1, CATEGORY: 2, ITEM: 3, OPTION: 4, QTY: 5, PLAN: 6, DEFECT: 7, GOOD: 8 };

function toNumber_(v) {
  if (typeof v === 'number') return v;
  const n = Number(String(v == null ? '' : v).replace(/,/g, '').trim());
  return isNaN(n) ? 0 : n;
}

function dateKey_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim().slice(0, 10);
}

function targetDate_() {
  const d = new Date();
  if (CONFIG.TARGET === 'yesterday') d.setDate(d.getDate() - 1);
  return d;
}

function fmt_(n) {
  return Number(n).toLocaleString('en-US');
}

function sumBy_(rows, keyFn) {
  const m = {};
  rows.forEach(function (r) {
    const k = keyFn(r) || '(미분류)';
    m[k] = (m[k] || 0) + toNumber_(r[COL.QTY]);
  });
  return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
}

/** 순수 계산 + 문구 생성 (시트/네트워크 의존 없음) */
function buildReport_(rows, dayKey) {
  const monthKey = dayKey.slice(0, 7);
  const dayRows = rows.filter(function (r) { return dateKey_(r[COL.DATE]) === dayKey; });
  const monthRows = rows.filter(function (r) { return dateKey_(r[COL.DATE]).slice(0, 7) === monthKey; });
  const head = '🏭 일일 생산 보고 · ' + dayKey;

  if (dayRows.length === 0) {
    return head + '\n\n⚠️ 오늘 입력된 데이터가 없습니다. (미입력이거나 일자 형식이 yyyy-mm-dd가 아닐 수 있습니다)';
  }
  const qty = dayRows.reduce(function (s, r) { return s + toNumber_(r[COL.QTY]); }, 0);
  const defect = dayRows.reduce(function (s, r) { return s + toNumber_(r[COL.DEFECT]); }, 0);
  const plan = dayRows.reduce(function (s, r) { return s + toNumber_(r[COL.PLAN]); }, 0);

  const lines = [head, ''];
  lines.push('총 생산 ' + fmt_(qty) + '개 · 양품 ' + fmt_(qty - defect) + '개 · 불량 ' + fmt_(defect) + '개' +
    (qty > 0 ? ' (' + (defect / qty * 100).toFixed(1) + '%)' : ''));
  if (plan > 0) lines.push('계획 ' + fmt_(plan) + '개 대비 달성률 ' + (qty / plan * 100).toFixed(1) + '%');
  else lines.push('계획수량 미입력 (달성률 생략)');

  lines.push('', '브랜드별');
  sumBy_(dayRows, function (r) { return r[COL.BRAND]; }).forEach(function (b) { lines.push('• ' + b[0] + ' ' + fmt_(b[1])); });

  lines.push('', '분류별');
  sumBy_(dayRows, function (r) { return r[COL.CATEGORY]; }).forEach(function (b) { lines.push('• ' + b[0] + ' ' + fmt_(b[1])); });

  lines.push('', '상위 품목 Top' + CONFIG.TOP_N);
  sumBy_(dayRows, function (r) { return r[COL.ITEM]; }).slice(0, CONFIG.TOP_N)
    .forEach(function (b, i) { lines.push((i + 1) + '. ' + b[0] + ' ' + fmt_(b[1])); });

  const mQty = monthRows.reduce(function (s, r) { return s + toNumber_(r[COL.QTY]); }, 0);
  const mDefect = monthRows.reduce(function (s, r) { return s + toNumber_(r[COL.DEFECT]); }, 0);
  const days = {};
  monthRows.forEach(function (r) { if (toNumber_(r[COL.QTY]) > 0) days[dateKey_(r[COL.DATE])] = true; });
  const dayCount = Object.keys(days).length;
  lines.push('', '📆 ' + monthKey + ' 누계');
  lines.push('생산 ' + fmt_(mQty) + '개 · 불량 ' + fmt_(mDefect) + '개 · 생산일 ' + dayCount + '일' +
    (dayCount > 0 ? ' · 일평균 ' + fmt_(Math.round(mQty / dayCount)) + '개' : ''));
  return lines.join('\n');
}

/** ICS 텍스트에서 종일 일정의 날짜들을 yyyy-MM-dd 집합으로 만든다. (DTEND는 포함하지 않는 날) */
function parseIcsDays_(text) {
  const days = {};
  const blocks = String(text).split('BEGIN:VEVENT').slice(1);
  blocks.forEach(function (b) {
    const st = /DTSTART(?:;[^:]*)?:(\d{8})/.exec(b);
    if (!st) return;
    const en = /DTEND(?:;[^:]*)?:(\d{8})/.exec(b);
    const d = new Date(Date.UTC(+st[1].slice(0, 4), +st[1].slice(4, 6) - 1, +st[1].slice(6, 8)));
    const end = en ? new Date(Date.UTC(+en[1].slice(0, 4), +en[1].slice(4, 6) - 1, +en[1].slice(6, 8))) : new Date(d.getTime() + 86400000);
    for (let t = d.getTime(); t < end.getTime(); t += 86400000) {
      const x = new Date(t);
      days[x.getUTCFullYear() + '-' + ('0' + (x.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + x.getUTCDate()).slice(-2)] = true;
    }
  });
  return days;
}

function isOffDay_(dayKey) {
  if (CONFIG.EXTRA_OFF_DAYS.indexOf(dayKey) >= 0) return true;
  if (!CONFIG.SKIP_HOLIDAYS) return false;
  try {
    const res = UrlFetchApp.fetch(CONFIG.HOLIDAY_ICS, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    return !!parseIcsDays_(res.getContentText())[dayKey];
  } catch (e) {
    // 확인 실패 시에는 전송한다(휴일 오전송이 보고 누락보다 낫다). 원인은 로그에 남긴다.
    console.warn('공휴일 확인 실패: ' + e.message);
    return false;
  }
}

function readRows_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) throw new Error('시트를 찾을 수 없습니다: ' + CONFIG.SHEET_NAME);
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 9).getValues();
}

function sendTelegram_(text) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('TELEGRAM_BOT_TOKEN');
  const chatId = props.getProperty('TELEGRAM_CHAT_ID');
  if (!token || !chatId) throw new Error('스크립트 속성에 TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID를 먼저 추가하세요.');
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    payload: { chat_id: chatId, text: text.slice(0, 4000) },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    // 응답 본문에는 토큰이 없다. URL(토큰 포함)은 기록하지 않는다.
    throw new Error('텔레그램 전송 실패: HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  }
}

/** force=true면 주말/공휴일 제외 규칙을 무시하고 보낸다. (트리거가 넘기는 이벤트 인자와 섞이지 않도록 내부 함수로 분리) */
function runReport_(force) {
  const d = targetDate_();
  const dayKey = Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  if (!force) {
    const dow = Number(Utilities.formatDate(d, CONFIG.TIMEZONE, 'u')); // 1=월 ... 7=일
    if (CONFIG.SKIP_WEEKENDS && dow >= 6) return;
    if (isOffDay_(dayKey)) return;
  }
  sendTelegram_(buildReport_(readRows_(), dayKey));
}

/** 매일 트리거가 호출 (주말/공휴일은 건너뜀) */
function sendDailyReport() {
  runReport_(false);
}

/** 1회 테스트용: 주말/공휴일이어도 지금 바로 전송 */
function testSend() {
  runReport_(true);
}

/** 특정 날짜 보고 테스트: 아래 날짜를 바꿔 실행 (설정/트리거에 영향 없음) */
function testSendDate() {
  const dayKey = '2026-12-04'; // yyyy-mm-dd
  sendTelegram_(buildReport_(readRows_(), dayKey));
}

/** 여러 날짜 보고 테스트: 날짜별로 메시지 1개씩 순서대로 전송 */
function testSendDates() {
  const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
  const rows = readRows_();
  days.forEach(function (dayKey) {
    sendTelegram_(buildReport_(rows, dayKey));
    Utilities.sleep(1000);
  });
}

/** 진단용: 어떤 봇/채팅으로 보내는지 확인 (토큰 값은 기록하지 않음) */
function diagnose() {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('TELEGRAM_BOT_TOKEN');
  const chatId = props.getProperty('TELEGRAM_CHAT_ID');
  console.log('토큰 설정됨: ' + !!token + ' / chat_id 설정됨: ' + !!chatId);
  if (!token) return;
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getMe', { muteHttpExceptions: true });
  const me = JSON.parse(res.getContentText());
  console.log('연결된 봇: ' + (me.ok ? '@' + me.result.username : '조회 실패(HTTP ' + res.getResponseCode() + ')'));
  const id = String(chatId || '').trim();
  console.log('chat_id: ' + id.slice(0, 3) + '*** (길이 ' + id.length + ')');
}

/** 매일 자동 전송 등록 (한 번만 실행). 기존 같은 트리거는 지우고 다시 만든다. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendDailyReport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendDailyReport').timeBased()
    .atHour(CONFIG.REPORT_HOUR).nearMinute(CONFIG.REPORT_MINUTE).everyDays(1)
    .inTimezone(CONFIG.TIMEZONE).create();
}
