/** Gera UUID v4 compatível com UUIDField do Django sem dependências nativas. */
export const gerarId = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const v = c === 'x' ? Math.floor(Math.random() * 16) : 8 + Math.floor(Math.random() * 4);
    return v.toString(16);
  });
