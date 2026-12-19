// このファイルは scripts/build-web.js が src/ の計算のコードから作る。直接直さない
// ── src/assignment/assignment.domain.js ──
'use strict';

/**
 * assignment/assignment.domain.js — 1枚のレシートの負担額の計算・検算（純粋関数）
 *
 * GAS固有のAPIは一切使用しない。Node.js と GAS の両方から読み込める。
 * 振り分け画面（web/index.html）でも、公開時にこのファイルをそのままコピーして使う
 * （scripts/build-web.js）。そのため各関数は、このファイルと settlement.domain.js の関数以外の
 * 外部の変数（CONFIG など）を参照しないこと。
 */

/**
 * 画面での選択を「自分の負担割合（0〜1）」に変換する。
 *
 * @param {string} choice 'self' | 'partner' | 'half' | 'ratio'
 * @param {number} [ratio] choice が 'ratio' のときの自分の割合（0〜100）
 * @returns {number|null} 自分の負担割合。選択が不正・未選択なら null
 */
function choiceToShare(choice, ratio) {
  if (choice === 'self') return 1;
  if (choice === 'partner') return 0;
  if (choice === 'half') return 0.5;
  if (choice === 'ratio') {
    if (typeof ratio !== 'number' || !isFinite(ratio) || ratio < 0 || ratio > 100) return null;
    return ratio / 100;
  }
  return null;
}

/**
 * 検算と警告フラグ。振り分けに依存しないため、読み取り直後にも使う。
 *
 * @param {Object} receipt Gemini が返す JSON
 * @returns {{checkOk: boolean, diff: number, hasPointsCoupons: boolean}}
 *   diff = レシート合計 − 計算上の合計
 */
function checkReceipt(receipt) {
  var sum = function (list) {
    return (list || []).reduce(function (s, x) { return s + x.amount; }, 0);
  };

  var expected = receipt.items.reduce(function (s, item) { return s + item.price; }, 0);
  if (!receipt.tax_included) expected += sum(receipt.tax);
  expected += sum(receipt.adjustments);

  return {
    checkOk: expected === receipt.total,
    diff: receipt.total - expected,
    hasPointsCoupons: receipt.points_coupons != null && receipt.points_coupons.length > 0,
  };
}

/**
 * 1枚のレシートについて、2人の負担額を計算する。
 *
 * 端数は支払った人が持つ：支払っていない人の負担額を1円未満切り捨てで確定し、
 * 支払った人の負担額 = 合計 − 支払っていない人の負担額 とする。
 *
 * @param {Object} receipt Gemini が返す JSON
 * @param {{payer: string, choices: {choice: string, ratio: number}[]}} assignment
 *   payer は 'self' | 'partner'。choices はレシートの品目と同じ順・同じ数。
 * @returns {{selfAmount: number, partnerAmount: number, shares: number[], flags: Object}}
 * @throws {Error} 支払者・品目の負担が未選択または不正なとき
 */
function calc(receipt, assignment) {
  if (!assignment || (assignment.payer !== 'self' && assignment.payer !== 'partner')) {
    throw new Error('支払った人が選ばれていません');
  }
  var choices = assignment.choices || [];
  if (choices.length !== receipt.items.length) {
    throw new Error('品目の数と振り分けの数が一致しません');
  }

  // ── 1. 振り分け（自分の負担割合 s：自分に price×s、パートナーに price×(1−s)） ──
  var shares = choices.map(function (c, i) {
    var s = choiceToShare(c && c.choice, c && c.ratio);
    if (s === null) throw new Error((i + 1) + '番目の品目の負担が選ばれていません');
    return s;
  });

  var selfRaw = 0;
  var partnerRaw = 0;
  receipt.items.forEach(function (item, i) {
    selfRaw += item.price * shares[i];
    partnerRaw += item.price * (1 - shares[i]);
  });

  // ── 2 & 3. 外税の按分（税率ごとに、その税率の品目に占める比率で） ──
  if (!receipt.tax_included && receipt.tax && receipt.tax.length > 0) {
    receipt.tax.forEach(function (taxEntry) {
      var selfRate = 0;
      var partnerRate = 0;
      receipt.items.forEach(function (item, i) {
        if (item.tax_rate !== taxEntry.rate) return;
        selfRate += item.price * shares[i];
        partnerRate += item.price * (1 - shares[i]);
      });
      var rateTotal = selfRate + partnerRate;
      if (rateTotal === 0) return;
      selfRaw += taxEntry.amount * (selfRate / rateTotal);
      partnerRaw += taxEntry.amount * (partnerRate / rateTotal);
    });
  }

  // ── 4. 調整額の按分（ここまでの各自の金額の比率で） ──
  if (receipt.adjustments && receipt.adjustments.length > 0) {
    var adjustTotal = receipt.adjustments.reduce(function (s, a) { return s + a.amount; }, 0);
    var running = selfRaw + partnerRaw;
    if (running !== 0) {
      var selfPart = adjustTotal * (selfRaw / running);
      selfRaw += selfPart;
      partnerRaw += adjustTotal - selfPart;
    } else {
      selfRaw += adjustTotal / 2;
      partnerRaw += adjustTotal / 2;
    }
  }

  // ── 5. 端数処理（1回だけ）：支払っていない人を切り捨て ──
  // 浮動小数の誤差（例：335.99999999）で1円ずれないよう、切り捨ての前に丸める
  var floorYen = function (x) { return Math.floor(Math.round(x * 1e6) / 1e6); };
  var selfAmount;
  var partnerAmount;
  if (assignment.payer === 'self') {
    partnerAmount = floorYen(partnerRaw);
    selfAmount = receipt.total - partnerAmount;
  } else {
    selfAmount = floorYen(selfRaw);
    partnerAmount = receipt.total - selfAmount;
  }

  return {
    selfAmount: selfAmount,
    partnerAmount: partnerAmount,
    shares: shares,
    flags: checkReceipt(receipt),
  };
}

// GAS と Node.js の両方から読み込めるようにする
if (typeof module !== 'undefined') {
  module.exports = { calc, checkReceipt, choiceToShare };
}

// ── src/settlement/settlement.domain.js ──
'use strict';

/**
 * settlement/settlement.domain.js — 複数レシートの精算額の計算（純粋関数）
 *
 * GAS固有のAPIは一切使用しない。Node.js と GAS の両方から読み込める。
 * 振り分け画面でも、公開時にこのファイルをそのままコピーして使うため、外部の変数を参照しないこと。
 */

/**
 * 支払者と各自の負担額から、どちらがどちらに何円渡すかを計算する。
 *
 * 各レシートで「支払っていない人の負担額」を支払った人への借りとして合計し、
 * 2人の借りを相殺する。金額は calc() で整数に確定済みなので、ここでは端数処理をしない。
 *
 * @param {{payer: string, selfAmount: number, partnerAmount: number}[]} receipts
 * @returns {{selfOwes: number, partnerOwes: number, from: string|null, to: string|null, amount: number}}
 *   from・to は 'self' | 'partner'。差額が0なら null
 */
function settle(receipts) {
  var selfOwes = 0;
  var partnerOwes = 0;

  receipts.forEach(function (r) {
    if (r.payer === 'partner') {
      selfOwes += r.selfAmount;
    } else if (r.payer === 'self') {
      partnerOwes += r.partnerAmount;
    } else {
      throw new Error('支払者が不正なレシートがあります');
    }
  });

  var diff = selfOwes - partnerOwes;
  return {
    selfOwes: selfOwes,
    partnerOwes: partnerOwes,
    from: diff > 0 ? 'self' : diff < 0 ? 'partner' : null,
    to: diff > 0 ? 'partner' : diff < 0 ? 'self' : null,
    amount: Math.abs(diff),
  };
}

if (typeof module !== 'undefined') {
  module.exports = { settle };
}
