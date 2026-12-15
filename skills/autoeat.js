'use strict';

/*
 * autoeat — чистая логика команды !autoeat [1|0].
 *
 * Без переключения (toggle):
 *   !autoeat    — показать состояние, ничего не менять;
 *   !autoeat 1  — включить авто-поедание;
 *   !autoeat 0  — выключить авто-поедание;
 *   что угодно ещё — честная подсказка, состояние не менять.
 *
 * Состояние AUTO_EAT и side-effects живут в index.js; сюда приходят
 * args (токены после команды), current (текущее состояние), envThreshold
 * (process.env.BOT_EAT_FOOD || 45). Возврат { enabled, changed, answer }.
 */

const DEFAULT_EAT_FOOD = 45;

const USAGE_QUERY = 'Команды: !autoeat 1 / !autoeat 0.';
const USAGE_FULL =
  'Команда: !autoeat [1|0]. !autoeat — статус, !autoeat 1 — включить, !autoeat 0 — выключить.';

function thresholdShown(envThreshold) {
  return envThreshold || DEFAULT_EAT_FOOD;
}

function statusSentence(enabled, envThreshold) {
  return enabled
    ? `Авто-поедание включено (порог ${thresholdShown(envThreshold)}).`
    : `Авто-поедание выключено (порог ${thresholdShown(envThreshold)}).`;
}

function render(enabled, envThreshold, usage) {
  return `${statusSentence(enabled, envThreshold)} ${usage}`;
}

/**
 * autoEatCommand(args, current, envThreshold) → { enabled, changed, answer }
 * args — массив аргументов после `!autoeat` ([] = запрос статуса).
 * Ровно `['1']` включает, ровно `['0']` выключает; всё прочее — usage-ошибка.
 */
function autoEatCommand(args, current, envThreshold) {
  const list = Array.isArray(args) ? args : [];
  const enabledNow = current === true;

  if (list.length === 0) {
    return {
      enabled: enabledNow,
      changed: false,
      answer: render(enabledNow, envThreshold, USAGE_QUERY),
    };
  }

  if (list.length === 1 && list[0] === '1') {
    return {
      enabled: true,
      changed: !enabledNow,
      answer: render(true, envThreshold, USAGE_QUERY),
    };
  }

  if (list.length === 1 && list[0] === '0') {
    return {
      enabled: false,
      changed: enabledNow,
      answer: render(false, envThreshold, USAGE_QUERY),
    };
  }

  return {
    enabled: enabledNow,
    changed: false,
    answer: render(enabledNow, envThreshold, USAGE_FULL),
  };
}

module.exports = {
  autoEatCommand,
  USAGE_QUERY,
  USAGE_FULL,
  DEFAULT_EAT_FOOD,
};
