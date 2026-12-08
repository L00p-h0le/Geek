export async function copy(value: string, notify: (text: string) => void) {
  try {
    await navigator.clipboard.writeText(value);
    notify('Copied to clipboard.');
  } catch {
    notify('Clipboard access failed. Select and copy the text manually.');
  }
}
