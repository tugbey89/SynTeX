/**
 * The client ID and secret in a file: the one Google Cloud downloads for an OAuth client of type
 * "Desktop app", or SynTeX's own google-client.json. Throws an Error saying what's wrong with it.
 */
export function parseGoogleClient(text: string): { clientId: string; clientSecret: string } {
  type Client = Record<string, unknown> | undefined;
  let file: Client;
  try {
    file = JSON.parse(text.replace(/^\ufeff/, '')) as Client;
  } catch {
    file = undefined;
  }
  if (!file || typeof file !== 'object') throw new Error('This isn\'t the JSON file Google Cloud downloads for an OAuth client.');
  if (file.web) throw new Error('This OAuth client is of type "Web application". Create one of type "Desktop app" and choose its file.');
  const installed = file.installed as Client;
  const clientId = installed?.client_id ?? file.clientId;
  const clientSecret = installed?.client_secret ?? file.clientSecret;
  if (typeof clientId !== 'string' || !clientId) throw new Error('There is no client ID in this file. Choose the JSON file of an OAuth client of type "Desktop app".');
  if (typeof clientSecret !== 'string' || !clientSecret) {
    throw new Error('There is no client secret in this file. In Google Cloud, add a new secret to the client and download the file then.');
  }
  return { clientId, clientSecret };
}
