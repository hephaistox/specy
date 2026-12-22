/** The text of a diagnostic: since LSP 3.18 its message may also be markup. */
export const messageOf = (d: { message: string | { value: string } }): string => (typeof d.message === 'string' ? d.message : d.message.value);
