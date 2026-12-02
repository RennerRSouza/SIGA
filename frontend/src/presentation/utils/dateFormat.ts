function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatarDataPtBr(timestamp: number): string {
  const d = new Date(timestamp);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function formatarDataHoraPtBr(timestamp: number): string {
  const d = new Date(timestamp);
  return `${formatarDataPtBr(timestamp)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
