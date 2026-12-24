/**
 * Personal CRM API — Gregorian holiday computation & yearly top-up.
 */

function computeEasterDate_(year) {
  var a = year % 19;
  var b = Math.floor(year / 100);
  var c = year % 100;
  var d = Math.floor(b / 4);
  var e = b % 4;
  var f = Math.floor((b + 8) / 25);
  var g = Math.floor((b - f + 1) / 3);
  var h = (19 * a + b - d - g + 15) % 30;
  var i = Math.floor(c / 4);
  var k = c % 4;
  var l = (32 + 2 * e + 2 * i - h - k) % 7;
  var m = Math.floor((a + 11 * h + 22 * l) / 451);
  var month = Math.floor((h + l - 7 * m + 114) / 31);
  var day = ((h + l - 7 * m + 114) % 31) + 1;
  return year + '-' + pad2_(month) + '-' + pad2_(day);
}

function computeNthWeekday_(year, month1, weekday0Sun, nth) {
  var firstDow = new Date(Date.UTC(year, month1 - 1, 1)).getUTCDay();
  var offset = (weekday0Sun - firstDow + 7) % 7;
  var day = 1 + offset + (nth - 1) * 7;
  return year + '-' + pad2_(month1) + '-' + pad2_(day);
}

function generateHolidaysForYear_(year) {
  var close = 'Inner Circle,Close Friends & Family';
  return [
    { holiday_key: 'new_years', label: "New Year's", year: year, date: year + '-01-01', default_tiers: close, enabled: true },
    { holiday_key: 'easter', label: 'Easter', year: year, date: computeEasterDate_(year), default_tiers: close, enabled: true },
    { holiday_key: 'mothers_day', label: "Mother's Day", year: year, date: computeNthWeekday_(year, 5, 0, 2), default_tiers: '', enabled: true },
    { holiday_key: 'fathers_day', label: "Father's Day", year: year, date: computeNthWeekday_(year, 6, 0, 3), default_tiers: '', enabled: true },
    { holiday_key: 'thanksgiving', label: 'Thanksgiving', year: year, date: computeNthWeekday_(year, 11, 4, 4), default_tiers: close, enabled: true },
    { holiday_key: 'christmas', label: 'Christmas', year: year, date: year + '-12-25', default_tiers: close, enabled: true }
  ];
}

function ensureHolidaysTopUp_(ss, minStartYear, minEndYear) {
  var existing = readTable_(ss, 'Holidays', 0);
  var seen = {};
  for (var i = 0; i < existing.length; i++) {
    seen[existing[i].holiday_key + ':' + existing[i].year] = true;
  }
  var toAdd = [];
  for (var y = minStartYear; y <= minEndYear; y++) {
    var list = generateHolidaysForYear_(y);
    for (var j = 0; j < list.length; j++) {
      var item = list[j];
      var key = item.holiday_key + ':' + item.year;
      if (!seen[key]) {
        toAdd.push(rowToArray_('Holidays', item));
      }
    }
  }
  if (toAdd.length > 0) {
    appendRowsSafe_(getTab_(ss, 'Holidays'), toAdd, 1, 0);
  }
  return toAdd.length;
}
