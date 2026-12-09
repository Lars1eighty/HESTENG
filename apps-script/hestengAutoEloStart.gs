/**
 * HESTENG Legacy – automatisk ELO-startliste, torsdag 18:30 (Danmark).
 *
 * Installation i det aktive, arktilknyttede Google Apps Script:
 *  1. Opret denne fil.
 *  2. Kør hestengInstallerEloStartTrigger() én gang som ejer.
 *  3. Der kræves et forberedt LIVE_START_AKTUEL-ark og fire dashboardformler
 *     der slår op i LIVE_START_AKTUEL!A:C (ikke en datolåst fane).
 *
 * Triggere i Apps Script starter ikke nødvendigvis på sekundet.
 * Et let 5-minutters trigger-tjek tager snapshot første gang mellem
 * kl. 18:30 og 19:00 på en torsdag, inden klubaftenen starter.
 * Arkivet LIVE_START_YYYYMMDD oprettes kun én gang og overskrives aldrig.
 *
 * Rører IKKE DC_Raw, DC_Matches, ELO-beregning, Tilmelding eller flueben.
 */

function hestengEloStartInfo_(now) {
  const tz = 'Europe/Copenhagen';
  const dateKey = Utilities.formatDate(now, tz, 'yyyyMMdd');
  const hourMinute = Number(Utilities.formatDate(now, tz, 'HHmm'));
  const yyyy = Number(dateKey.slice(0, 4));
  const mm = Number(dateKey.slice(4, 6));
  const dd = Number(dateKey.slice(6, 8));
  const serial = Math.round((Date.UTC(yyyy, mm - 1, dd) - Date.UTC(1899, 11, 30)) / 86400000);
  const isThursday = new Date(Date.UTC(yyyy, mm - 1, dd)).getUTCDay() === 4;
  return { tz: tz, key: dateKey, serial: serial, isThursday: isThursday,
    inWindow: isThursday && hourMinute >= 1830 && hourMinute < 1900 };
}

function hestengEloStartName_(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Returnerer [navn, startplacering, ELO] – samme population som LIVE_DASHBOARD. */
function hestengBeregnEloStart_(liveRows, playerRows, excludedNames) {
  const playerMap = new Map();
  playerRows.forEach(row => {
    const key = hestengEloStartName_(row[0]);
    const elo = Number(row[1]);
    if (key && Number.isFinite(elo)) playerMap.set(key, elo);
  });
  const result = [];
  const seen = new Set();
  liveRows.forEach((row, i) => {
    const name = String(row[1] || '').trim();
    const key = hestengEloStartName_(name);
    if (!key || excludedNames.has(key)) return;
    if (seen.has(key)) throw new Error('Dobbelt spiller i Live Aktiv: ' + name);
    if (!playerMap.has(key)) throw new Error('Spiller mangler i Players: ' + name);
    seen.add(key);
    result.push({ name: name, elo: playerMap.get(key), index: i });
  });
  if (result.length < 2) throw new Error('Live Aktiv indeholder for få spillere. Intet snapshot oprettet.');
  result.sort((a, b) => b.elo - a.elo || a.index - b.index);
  return result.map((row, i) => [row.name, i + 1, row.elo]);
}

/** Fail-safe: opret ikke en falsk startliste efter ELO-kampe er bogført i dag. */
function hestengEloStartErKampeBeregnet_(matchesSheet, dateKey, tz) {
  if (!matchesSheet || matchesSheet.getLastRow() < 2) return false;
  const rows = matchesSheet.getRange(2, 2, matchesSheet.getLastRow() - 1, 6).getValues();
  const dateSerial = Number(dateKey.slice(0, 4));
  const mm = Number(dateKey.slice(4, 6));
  const dd = Number(dateKey.slice(6, 8));
  const targetSerial = Math.round(
    (Date.UTC(dateSerial, mm - 1, dd) - Date.UTC(1899, 11, 30)) / 86400000);
  return rows.some(row => {
    if (String(row[5] || '').trim().toUpperCase() !== 'X') return false;
    const value = row[0];
    if (value instanceof Date) return Utilities.formatDate(value, tz, 'yyyyMMdd') === dateKey;
    if (typeof value === 'number') return Math.floor(value) === targetSerial;
    const str = String(value || '').trim();
    return str.slice(0, 10).replace(/-/g, '') === dateKey;
  });
}

/** Søndage og resten af døgnet: retur uden at åbne regnearket. */
function hestengEloStartTrigger() {
  const info = hestengEloStartInfo_(new Date());
  if (!info.inWindow) return { status: 'udenfor_vindue', date: info.key };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return { status: 'laast' };
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const current = ss.getSheetByName('LIVE_START_AKTUEL');
    if (!current) throw new Error('LIVE_START_AKTUEL mangler. Installation er ikke gennemført.');
    const currentDay = Number(current.getRange('D2').getValue());
    if (currentDay === info.serial) return { status: 'allerede_oprettet', date: info.key };

    const archiveName = 'LIVE_START_' + info.key;
    let archive = ss.getSheetByName(archiveName);
    let list;

    if (archive) {
      // Afbrudt trigger? Gendan fra arkivet – tag aldrig nye ELO-tal fra Players.
      if (Number(archive.getRange('D2').getValue()) !== info.serial)
        throw new Error('Eksisterende arkiv er ufuldstændigt: ' + archiveName);
      const n = archive.getLastRow();
      if (n < 3) throw new Error('Eksisterende arkiv er tomt: ' + archiveName);
      list = archive.getRange(2, 1, n - 1, 3).getValues();
    } else {
      const matchSheet = ss.getSheetByName('DC_Matches');
      if (!matchSheet) throw new Error('DC_Matches mangler. Intet snapshot oprettet.');
      if (hestengEloStartErKampeBeregnet_(matchSheet, info.key, info.tz)) {
        throw new Error('ELO-kampe er allerede beregnet i dag. Startlisten må ikke overskrives.');
      }

      const players = ss.getSheetByName('Players');
      const live = ss.getSheetByName('Live Aktiv');
      const blockedSheet = ss.getSheetByName('Udelukkede');
      if (!players || !live || !blockedSheet)
        throw new Error('Players, Live Aktiv eller Udelukkede mangler.');

      const excluded = new Set();
      if (blockedSheet.getLastRow() > 1) {
        blockedSheet.getRange(2, 1, blockedSheet.getLastRow() - 1, 1)
          .getValues().forEach(row => { const key = hestengEloStartName_(row[0]); if (key) excluded.add(key); });
      }
      const n = players.getLastRow();
      const pRows = n > 1 ? players.getRange(2, 1, n - 1, 2).getValues() : [];
      const liveRows = live.getRange('A2:C200').getValues();
      list = hestengBeregnEloStart_(liveRows, pRows, excluded);
      if (list.length > 99) throw new Error('Startlisten har flere end 99 spillere.');

      archive = ss.insertSheet(archiveName);
      archive.getRange(1, 1, 1, 4).setValues([['Navn', 'Placering', 'ELO', 'Dato']]);
      archive.getRange(2, 1, list.length, 4)
        .setValues(list.map((row, i) => [row[0], row[1], row[2], i === 0 ? info.serial : '']));
      archive.hideSheet();
    }

    // Kun nutidens visning opdateres. Historiske snapshots ligger urørt.
    const clearCount = Math.max(current.getLastRow() - 1, list.length);
    if (clearCount > 0) current.getRange(2, 1, clearCount, 4).clearContent();
    current.getRange(1, 1, 1, 4).setValues([['Navn', 'Placering', 'ELO', 'Dato']]);
    current.getRange(2, 1, list.length, 4)
      .setValues(list.map((row, i) => [row[0], row[1], row[2], i === 0 ? info.serial : '']));
    SpreadsheetApp.flush();
    Logger.log('HESTENG ELO-start ' + info.key + ': ' + list.length + ' spillere');
    return { status: 'klar', date: info.key, players: list.length };
  } finally {
    lock.releaseLock();
  }
}

/** Køres én gang i Google Apps Script med ejers autorisation. */
function hestengInstallerEloStartTrigger() {
  const handler = 'hestengEloStartTrigger';
  const found = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === handler);
  if (found) return { status: 'eksisterer' };
  ScriptApp.newTrigger(handler).timeBased().everyMinutes(5).create();
  return { status: 'oprettet', intervalMinutter: 5 };
}

/** Read-only kontrol af forudsætninger før 10. december. */
function hestengKontrollerEloStart() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const required = ['Players', 'Live Aktiv', 'DC_Matches', 'Udelukkede', 'LIVE_START_AKTUEL'];
  const missing = required.filter(name => !ss.getSheetByName(name));
  if (missing.length) throw new Error('Mangler faner: ' + missing.join(', '));
  const active = ss.getSheetByName('LIVE_START_AKTUEL');
  const triggers = ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'hestengEloStartTrigger').length;
  const status = { triggerAntal: triggers, startDato: active.getRange('D2').getValue(),
    startRækker: Math.max(0, active.getLastRow() - 1) };
  Logger.log(JSON.stringify(status));
  return status;
}
