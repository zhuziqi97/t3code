export function formatConveneTimestamp(value: string, locale: string) {
  const date = new Date(value);
  const day = date.toLocaleDateString(locale, {
    month: "long",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
  return `${day} ${formatTime(date, locale)}`;
}

function formatTime(date: Date, locale: string) {
  return date.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(/^zh(?:-|$)/i.test(locale) ? { hourCycle: "h23" } : {}),
  });
}

export function formatConveneInboxTimestamp(value: string, locale: string, yesterday: string) {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return formatTime(date, locale);
  const previousDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === previousDay.toDateString()) return yesterday;
  return date.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}
