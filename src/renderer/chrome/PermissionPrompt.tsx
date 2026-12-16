import { useState } from 'react';
import type { PermissionRequest } from '../../shared/types';
import { send } from '../lib/bridge';

const WHAT: Record<PermissionRequest['permission'], string> = {
  media: 'use your',
  geolocation: 'know your location',
  notifications: 'show notifications',
  'clipboard-read': 'read your clipboard',
  midiSysex: 'fully control your MIDI devices',
  'idle-detection': 'know when you are away',
  'window-management': 'manage windows on your displays',
  'storage-access': 'use its cookies while embedded in other sites',
  openExternal: 'open another app',
};

/**
 * Asked in trusted chrome, never over the page: a site cannot draw a fake
 * version of this card, and the origin shown is the one Chromium reported.
 */
export function PermissionPrompt({ request }: { request: PermissionRequest }) {
  const [remember, setRemember] = useState(true);
  const host = request.origin.replace(/^https?:\/\//, '');
  const what =
    request.permission === 'media'
      ? `${WHAT.media} ${request.detail}`
      : request.permission === 'openExternal' && request.detail
        ? `open a ${request.detail}: link in another app`
        : WHAT[request.permission];
  const respond = (allow: boolean) => void send({ type: 'permission.respond', id: request.id, allow, remember });

  return (
    <section className="prompt" role="alertdialog" aria-labelledby={`p-${request.id}`} key={request.id}>
      <p id={`p-${request.id}`} className="prompt-text">
        <strong>{host}</strong> wants to {what}.
      </p>
      <label className="prompt-remember">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember for this site
      </label>
      <div className="prompt-actions">
        <button className="btn btn-secondary" onClick={() => respond(false)}>
          Block
        </button>
        <button className="btn btn-primary" onClick={() => respond(true)} autoFocus>
          Allow
        </button>
      </div>
    </section>
  );
}
