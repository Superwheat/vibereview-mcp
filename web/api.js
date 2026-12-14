// The MCP App supplies these same operations over its host bridge.
async function json(response) {
  if (response.status === 204 || response.status === 409) return null;
  if (!response.ok) throw new Error('Review unavailable');
  return response.json();
}

export const api = {
  review: revision => fetch('review?revision=' + revision).then(json),
  decide: input => fetch('decision', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }).then(json),
  async attach(media, name) {
    media.src = 'media/' + name;
  },
};
