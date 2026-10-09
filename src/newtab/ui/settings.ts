import { redirectUri } from '../../sync/auth';
import { FOLDER_NAME, opsFileName, type RemoteDevice } from '../../sync/engine';
import type { SyncManager, SyncStatus } from '../../sync/manager';
import { IDLE_CHOICES, IDLE_UNITS, MIN_IDLE_MINUTES, normalizeSite, type TabSettings } from '../../tabs/park';
import { startEditing } from './inline';

/**
 * Pantalla de sincronización.
 *
 * Regla que la ordena: arriba va lo que le importa a alguien que solo quiere
 * sus bookmarks en dos computadoras — si anda, cuándo fue la última vez, qué
 * máquinas hay. Ids hexadecimales, nombres de archivo y contadores de ops son
 * información de diagnóstico y viven plegados abajo.
 */

const LABELS: Record<SyncStatus['state'], { text: string; tone: string }> = {
  'not-configured': { text: 'Sincronizar con Drive', tone: 'warn' },
  unavailable: { text: 'Sincronización no disponible', tone: 'off' },
  disconnected: { text: 'Sincronizar con Drive', tone: 'off' },
  expired: { text: 'Reconectar con Drive', tone: 'warn' },
  idle: { text: 'Sincronizado', tone: 'ok' },
  syncing: { text: 'Sincronizando…', tone: 'busy' },
  error: { text: 'Error al sincronizar', tone: 'bad' },
};

/** Titular grande del panel: una frase que dice qué está pasando. */
/**
 * Cuánto tiene que pasar sin que una máquina escriba para sugerir darla de baja.
 *
 * Una máquina que no sincroniza bloquea la purga de lápidas para siempre. Pero
 * darla de baja descarta lo que tenga sin subir, así que solo se SUGIERE: nada
 * se da de baja sin el click del usuario.
 */
export const INACTIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const HEADLINES: Record<SyncStatus['state'], string> = {
  'not-configured': 'Falta un paso para activar la sincronización',
  unavailable: 'La sincronización no está disponible acá',
  disconnected: 'Tus bookmarks están solo en esta computadora',
  expired: 'La sesión con Google caducó',
  idle: 'Tus bookmarks se guardan en Google Drive',
  syncing: 'Sincronizando con Google Drive…',
  error: 'No se pudo sincronizar',
};

export interface SettingsContext {
  manager: SyncManager;
  deviceId: string;
  /** Nombre legible de una máquina, si alguna se lo puso. */
  deviceName(id: string): string | null;
  renameDevice(name: string): void;
  /** Si otra máquina ya dio de baja a esta. */
  isRetired(id: string): boolean;
  /** Da de baja una máquina inactiva, previa confirmación. */
  retireDevice(id: string): void;
  /** Cuántos registros de uso hay acumulados, para mostrar el peso del historial. */
  usageCount: number;
  clearUsage(): void;
  /** Abre el diálogo de importación. */
  openImport(): void;
  /** Ausente fuera de la extensión, donde no hay pestañas que manejar. */
  tabs?: {
    /** Se lee en cada repintado: el panel se redibuja con cada cambio de sync. */
    current(): TabSettings;
    save(next: TabSettings): void;
  };
}

export function renderSyncBadge(host: HTMLElement, status: SyncStatus, onOpen: () => void): void {
  const label = LABELS[status.state];
  host.replaceChildren();
  host.dataset.tone = label.tone;
  host.title = status.lastError ?? label.text;
  // Fuera de la extensión (dev server) no hay nada que ofrecer.
  host.hidden = status.state === 'unavailable';

  const dot = document.createElement('span');
  dot.className = 'sync-dot';

  const text = document.createElement('span');
  text.className = 'sync-text';
  text.textContent =
    status.state === 'idle' && status.lastSync
      ? `Sincronizado ${relativeTime(status.lastSync)}`
      : label.text;

  host.append(dot, text);
  host.onclick = onOpen;
}

export function openSettings(ctx: SettingsContext): void {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg dlg--settings';

  const body = document.createElement('div');
  body.className = 'dlg-form';
  dlg.append(body);

  const unsubscribe = ctx.manager.onChange(() => paint());
  dlg.addEventListener('close', () => {
    unsubscribe();
    dlg.remove();
  });

  function paint(): void {
    const status = ctx.manager.getStatus();
    // Se conserva abierto/cerrado el bloque técnico entre repintados.
    const detailsOpen = body.querySelector('details')?.open ?? false;
    body.replaceChildren();

    body.append(header(status), devicesSection(ctx, status));
    if (ctx.tabs) body.append(tabsSection(ctx.tabs));
    body.append(importSection(ctx), usageSection(ctx));

    if (status.state === 'not-configured') body.append(setupBlock());
    if (status.state === 'expired') body.append(expiredNote());
    if (status.lastError) {
      body.append(errorBlock(status.lastError));
      // El mismatch se resuelve comparando un string: se muestra el string.
      if (/redirect_uri|mismatch/i.test(status.lastError)) body.append(redirectHelp());
    }
    if (status.state === 'idle' || status.state === 'syncing') body.append(privacyNote());

    body.append(technicalBlock(ctx, status, detailsOpen), actions(ctx, status, () => dlg.close('')));
  }

  document.body.append(dlg);
  paint();
  dlg.showModal();
}

function header(status: SyncStatus): HTMLElement {
  const box = document.createElement('div');
  box.className = 'settings-head';
  box.dataset.tone = LABELS[status.state].tone;

  const dot = document.createElement('span');
  dot.className = 'sync-dot';

  const title = document.createElement('h2');
  title.className = 'settings-headline';
  title.textContent = HEADLINES[status.state];

  const row = document.createElement('div');
  row.className = 'settings-head-row';
  row.append(dot, title);
  box.append(row);

  if (status.lastSync) {
    const when = document.createElement('p');
    when.className = 'settings-sub';
    when.textContent = `Última vez: ${relativeTime(status.lastSync)}`;
    box.append(when);
  }

  return box;
}

function devicesSection(ctx: SettingsContext, status: SyncStatus): HTMLElement {
  const box = document.createElement('section');
  box.className = 'settings-section';

  const title = document.createElement('h3');
  title.className = 'settings-section-title';
  title.textContent = 'Tus computadoras';
  box.append(title);

  const list = document.createElement('ul');
  list.className = 'device-list';

  // Antes de la primera sincronización solo se conoce esta máquina.
  const devices: RemoteDevice[] = status.lastResult?.devices.length
    ? status.lastResult.devices
    : [{ id: ctx.deviceId, lastWrite: '', isSelf: true }];

  for (const device of devices) {
    list.append(deviceRow(ctx, device));
  }
  box.append(list);
  return box;
}

function deviceRow(ctx: SettingsContext, device: RemoteDevice): HTMLElement {
  const row = document.createElement('li');
  row.className = `device${device.isSelf ? ' device--self' : ''}`;

  const icon = document.createElement('span');
  icon.className = 'device-icon';
  icon.textContent = '▤';

  const name = document.createElement('span');
  name.className = 'device-name';
  name.textContent = ctx.deviceName(device.id) ?? 'Computadora sin nombre';

  const lastWrite = device.lastWrite ? Date.parse(device.lastWrite) : NaN;
  const retired = !device.isSelf && ctx.isRetired(device.id);
  const inactive =
    !device.isSelf && !retired && Number.isFinite(lastWrite) && Date.now() - lastWrite > INACTIVE_AFTER_MS;

  const meta = document.createElement('span');
  meta.className = 'device-meta';
  meta.textContent = device.isSelf
    ? 'Esta computadora'
    : retired
      ? 'Dada de baja'
      : inactive
        ? `Inactiva, ${relativeTime(lastWrite)}`
        : Number.isFinite(lastWrite)
          ? relativeTime(lastWrite)
          : '';
  if (retired || inactive) row.classList.add('device--inactive');

  row.append(icon, name, meta);

  if (inactive) {
    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'btn btn--tiny';
    forget.textContent = 'Olvidar';
    forget.title = 'Dar de baja esta computadora: deja de frenar la limpieza del historial';
    forget.addEventListener('click', () => ctx.retireDevice(device.id));
    row.append(forget);
  }

  // Solo se renombra la propia: el nombre de las otras lo maneja cada dueña.
  if (device.isSelf) {
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'icon-btn';
    rename.textContent = '✎';
    rename.title = 'Cambiar el nombre de esta computadora';
    rename.addEventListener('click', () =>
      startEditing(name, name.textContent ?? '', (value) => ctx.renameDevice(value)),
    );
    row.append(rename);
  }

  return row;
}

/**
 * Estacionamiento de pestañas. Es configuración de ESTA computadora: cada una
 * decide cuándo cerrar sus propias pestañas, aunque las estacionadas se vean
 * en todas.
 */
function tabsSection(tabs: NonNullable<SettingsContext['tabs']>): HTMLElement {
  let current = tabs.current();
  const save = (patch: Partial<TabSettings>): void => {
    current = { ...current, ...patch };
    tabs.save(current);
  };

  const box = document.createElement('section');
  box.className = 'settings-section settings-tabs';

  const title = document.createElement('h3');
  title.className = 'settings-section-title';
  title.textContent = 'Pestañas';

  const detail = document.createElement('p');
  detail.className = 'settings-sub';
  detail.textContent =
    'Las pestañas que no usás se cierran y quedan en "Pestañas", arriba de tus ' +
    'tableros, para reabrirlas con un click. Nunca se tocan la pestaña activa, las ' +
    'fijadas ni las que están reproduciendo sonido. Se configura en cada computadora.';

  // Un solo selector en vez de "activar" + "después de": "Nunca" ES apagado,
  // y elegir un tiempo ya dice que se quiere el automático.
  const whenRow = document.createElement('label');
  whenRow.className = 'dlg-field';
  whenRow.append(fieldLabel('Suspender las pestañas sin uso'));
  const when = document.createElement('select');
  when.className = 'dlg-input';
  when.name = 'tabs-when';
  when.append(option('never', 'Nunca'));
  for (const choice of IDLE_CHOICES) when.append(option(String(choice.minutes), `Después de ${choice.label} sin usarlas`));
  when.append(option('custom', 'Otro tiempo…'));
  whenRow.append(when);

  // "Otro tiempo": cantidad y unidad, para cualquier valor que no esté en la lista.
  const custom = document.createElement('div');
  custom.className = 'settings-custom-idle';
  const amount = document.createElement('input');
  amount.className = 'dlg-input';
  amount.name = 'tabs-amount';
  amount.type = 'number';
  amount.min = '1';
  amount.step = '1';
  const unit = document.createElement('select');
  unit.className = 'dlg-input';
  unit.name = 'tabs-unit';
  for (const u of IDLE_UNITS) unit.append(option(String(u.minutes), u.label));
  custom.append(amount, unit, document.createTextNode('sin usarlas'));

  const preset = IDLE_CHOICES.some((c) => c.minutes === current.idleMinutes);
  when.value = !current.auto ? 'never' : preset ? String(current.idleMinutes) : 'custom';
  const split = splitMinutes(current.idleMinutes);
  amount.value = String(split.amount);
  unit.value = String(split.unit);
  custom.hidden = when.value !== 'custom';

  const saveCustom = (): void => {
    const minutes = Math.round(Number(amount.value) * Number(unit.value));
    if (Number.isFinite(minutes) && minutes >= MIN_IDLE_MINUTES) save({ auto: true, idleMinutes: minutes });
  };
  when.addEventListener('change', () => {
    custom.hidden = when.value !== 'custom';
    if (when.value === 'never') save({ auto: false });
    else if (when.value === 'custom') saveCustom();
    else save({ auto: true, idleMinutes: Number(when.value) });
  });
  amount.addEventListener('change', saveCustom);
  unit.addEventListener('change', saveCustom);

  const keepRow = document.createElement('label');
  keepRow.className = 'dlg-field';
  keepRow.append(fieldLabel('Nunca suspender estos sitios (uno por línea)'));
  const keep = document.createElement('textarea');
  keep.className = 'dlg-input';
  keep.name = 'tabs-keep';
  keep.rows = 3;
  keep.placeholder = 'mail.google.com\nmeet.google.com';
  keep.value = current.keep.join('\n');
  keepRow.append(keep);

  keep.addEventListener('change', () => {
    const sites = keep.value.split('\n').map(normalizeSite).filter(Boolean);
    keep.value = sites.join('\n');
    save({ keep: sites });
  });

  box.append(title, detail, whenRow, custom, keepRow);
  return box;
}

/** Expresa los minutos en la unidad más grande que los divida exacto: 240 → 4 horas. */
function splitMinutes(minutes: number): { amount: number; unit: number } {
  const unit = [...IDLE_UNITS].reverse().find((u) => minutes % u.minutes === 0) ?? IDLE_UNITS[0];
  return { amount: minutes / unit.minutes, unit: unit.minutes };
}

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

function fieldLabel(text: string): HTMLElement {
  const label = document.createElement('span');
  label.className = 'dlg-label';
  label.textContent = text;
  return label;
}

/** Traer marcadores desde otro servicio. */
function importSection(ctx: SettingsContext): HTMLElement {
  const box = document.createElement('section');
  box.className = 'settings-section';

  const title = document.createElement('h3');
  title.className = 'settings-section-title';
  title.textContent = 'Importar';

  const detail = document.createElement('p');
  detail.className = 'settings-sub';
  detail.textContent =
    'Traé tus marcadores desde Papaly, Chrome, Firefox y otros. Antes de aplicar ' +
    'nada se muestra qué se entendió del archivo.';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn--ghost';
  button.textContent = 'Importar marcadores…';
  button.addEventListener('click', () => ctx.openImport());

  box.append(title, detail, button);
  return box;
}

/**
 * Estadísticas de uso: qué son y cómo borrarlas.
 *
 * Van en configuración y no en el tablero porque son datos que se acumulan
 * solos: sin un lugar donde verlas y vaciarlas, el usuario no tiene forma de
 * saber que existen ni de deshacerse de ellas.
 */
function usageSection(ctx: SettingsContext): HTMLElement {
  const box = document.createElement('section');
  box.className = 'settings-section';

  const title = document.createElement('h3');
  title.className = 'settings-section-title';
  title.textContent = 'Estadísticas de uso';

  const detail = document.createElement('p');
  detail.className = 'settings-sub';
  detail.textContent =
    ctx.usageCount > 0
      ? `Alimentan los paneles de recientes y más usados. Hay ${ctx.usageCount} registro(s) acumulados.`
      : 'Alimentan los paneles de recientes y más usados. Todavía no hay ninguno.';

  box.append(title, detail);

  if (ctx.usageCount > 0) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn btn--ghost';
    clear.textContent = 'Borrar estadísticas de esta computadora';
    clear.addEventListener('click', () => ctx.clearUsage());
    box.append(clear);
  }

  return box;
}

function privacyNote(): HTMLElement {
  const note = document.createElement('p');
  note.className = 'settings-sub settings-privacy';
  note.textContent =
    `Se guardan en una carpeta privada de tu Drive (${FOLDER_NAME}) que solo esta ` +
    'extensión puede ver. No aparece entre tus archivos ni ocupa espacio visible.';
  return note;
}

/**
 * Muestra el error, convirtiendo en links las URLs que traiga.
 *
 * Google suele incluir en el mensaje el link exacto para arreglar el problema
 * ("habilitá la API acá"). Dejarlo como texto plano obliga a seleccionarlo y
 * copiarlo a mano justo cuando alguien ya está peleando con un error.
 *
 * Se arma nodo por nodo con `textContent`: nunca `innerHTML`, porque el texto
 * viene de una respuesta remota.
 */
/**
 * Explica la caducidad y, sobre todo, que no se perdió nada.
 *
 * Sin esto la reconexión periódica parece que la extensión se olvida sola, y
 * deja la duda de si los cambios hechos mientras tanto sobrevivieron. Sí
 * sobreviven: quedan en el log local y suben enteros al reconectar.
 */
function expiredNote(): HTMLElement {
  const box = document.createElement('div');

  const what = document.createElement('p');
  what.className = 'settings-sub';
  what.textContent =
    'Google entrega permisos que vencen a las pocas horas y hay que renovarlos. ' +
    'La renovación automática no pudo completarse, así que hace falta autorizar ' +
    'de nuevo con un click.';

  const safe = document.createElement('p');
  safe.className = 'settings-sub';
  safe.textContent =
    'No se perdió nada: lo que hiciste mientras tanto está guardado en esta ' +
    'computadora y se sube completo al reconectar.';

  box.append(what, safe);
  return box;
}

function errorBlock(message: string): HTMLElement {
  const box = document.createElement('p');
  box.className = 'settings-error';

  const parts = message.split(/(https?:\/\/[^\s"'<>)]+)/g);
  for (const part of parts) {
    if (/^https?:\/\//.test(part)) {
      const link = document.createElement('a');
      link.href = part;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = part;
      box.append(link);
    } else if (part) {
      box.append(document.createTextNode(part));
    }
  }
  return box;
}

/**
 * Instrucciones de setup. Van en la UI y no solo en el README porque sin el
 * client_id el sync no arranca, y el error de Chrome no dice qué falta.
 */
function setupBlock(): HTMLElement {
  const box = document.createElement('div');

  const note = document.createElement('p');
  note.className = 'settings-sub';
  note.textContent =
    'Es un paso de una sola vez, del lado del desarrollador. Una vez hecho, conectar ' +
    'la cuenta es un solo click acá y en cualquier otra computadora.';
  box.append(note);

  const steps = document.createElement('ol');
  steps.className = 'settings-steps';
  for (const step of [
    'Entrá a console.cloud.google.com y creá un proyecto.',
    'Activá la API de Google Drive.',
    'En Credenciales, creá un ID de cliente OAuth de tipo "Aplicación web".',
    'Pegá este valor en "URIs de redireccionamiento autorizados" (no en "Orígenes autorizados de JavaScript"):',
    'Copiá el client_id generado en oauth2.client_id del manifest.json.',
    'Reconstruí con npm run build y recargá la extensión.',
  ]) {
    const li = document.createElement('li');
    li.textContent = step;
    steps.append(li);
    // El URI va debajo de su paso, copiable, no embebido en el texto.
    if (step.startsWith('Pegá este valor')) li.append(copyRow(redirectUri() || '—'));
  }
  box.append(steps);
  return box;
}

/**
 * Bloque de rescate para `redirect_uri_mismatch`: el error se arregla mirando
 * un string, así que se muestra el string en vez de describirlo.
 */
function redirectHelp(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'settings-fixit';

  const title = document.createElement('p');
  title.className = 'settings-sub';
  title.textContent =
    'Este URI tiene que estar registrado, exactamente igual, en "URIs de ' +
    'redireccionamiento autorizados" de tu cliente OAuth (ojo: no es el mismo ' +
    'campo que "Orígenes autorizados de JavaScript"):';

  box.append(title, copyRow(redirectUri() || '—'));
  return box;
}

/** Diagnóstico: plegado, porque no le sirve a nadie que solo quiere sus bookmarks. */
function technicalBlock(ctx: SettingsContext, status: SyncStatus, open: boolean): HTMLElement {
  const details = document.createElement('details');
  details.className = 'settings-tech';
  details.open = open;

  const summary = document.createElement('summary');
  summary.textContent = 'Detalles técnicos';
  details.append(summary);

  const rows: [string, string][] = [
    ['ID de esta computadora', ctx.deviceId],
    ['Carpeta en Drive', `${FOLDER_NAME}/ (privada de la app)`],
    ['Archivo de esta computadora', opsFileName(ctx.deviceId)],
    ['URI de redireccionamiento', redirectUri() || '—'],
  ];

  if (status.lastResult) {
    const { pulled, pushed, skipped, pruned, purged } = status.lastResult;
    rows.push(['Última pasada', `${pulled} recibidas · ${pushed} enviadas`]);
    if (pruned > 0 || purged > 0) {
      rows.push(['Compactación', `${pruned} escrituras viejas · ${purged} borrados purgados`]);
    }
    if (skipped > 0) rows.push(['Líneas descartadas', String(skipped)]);
  }

  const list = document.createElement('dl');
  list.className = 'settings-details';
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    list.append(dt, dd);
  }
  details.append(list);
  return details;
}

function actions(ctx: SettingsContext, status: SyncStatus, close: () => void): HTMLElement {
  const footer = document.createElement('footer');
  footer.className = 'dlg-actions';
  footer.append(button('Cerrar', 'btn', close));

  const connected = status.state === 'idle' || status.state === 'syncing' || status.state === 'error';
  if (connected) {
    footer.append(
      button('Desconectar', 'btn', () => void ctx.manager.disconnect()),
      button(
        status.state === 'syncing' ? 'Sincronizando…' : 'Sincronizar ahora',
        'btn btn--primary',
        () => void ctx.manager.run(),
        status.state === 'syncing',
      ),
    );
  } else if (status.state === 'disconnected' || status.state === 'expired') {
    footer.append(
      button(
        status.state === 'expired' ? 'Reconectar con Google' : 'Conectar con Google',
        'btn btn--primary',
        () => void ctx.manager.connect(),
      ),
    );
  }

  return footer;
}

/**
 * Valor exacto con botón de copiar.
 *
 * El `redirect_uri` tiene que coincidir CARÁCTER POR CARÁCTER con el registrado
 * en Cloud Console —una barra final de más o de menos da `redirect_uri_mismatch`—
 * y además el ID de la extensión sale en runtime, no de lo que uno calcule.
 * Copiar y pegar elimina las dos fuentes de error.
 */
function copyRow(value: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'copy-row';

  const code = document.createElement('code');
  code.className = 'copy-value';
  code.textContent = value;

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'btn btn--tiny';
  copy.textContent = 'Copiar';
  copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(value).then(() => {
      copy.textContent = '¡Copiado!';
      setTimeout(() => (copy.textContent = 'Copiar'), 1500);
    });
  });

  row.append(code, copy);
  return row;
}

function button(label: string, className: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener('click', onClick);
  return btn;
}

export function relativeTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  const seconds = Math.round((Date.now() - ts) / 1000);
  if (seconds < 60) return 'recién';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'ayer' : `hace ${days} días`;
}

/**
 * Nombre por defecto de la máquina.
 *
 * Lleva un sufijo con parte del id porque dos computadoras con el mismo sistema
 * darían el mismo nombre y la lista sería inútil. Es un punto de partida para
 * que el usuario lo cambie por algo suyo.
 */
export function defaultDeviceName(deviceId: string): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const system = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua)
      ? 'Mac'
      : /CrOS/.test(ua)
        ? 'ChromeOS'
        : /Android/.test(ua)
          ? 'Android'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'este equipo';
  return `Chrome en ${system} (${deviceId.slice(0, 4)})`;
}
