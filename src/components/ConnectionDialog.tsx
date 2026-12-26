import { Check, CheckCircle, Database, PlugsConnected, Plus, ShieldCheck, Trash, WarningCircle } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { deleteConnection, openDialog, saveConnection } from "../actions";
import { testConnection, toAppError, trustHost } from "../lib/api";
import { parseConnectionUrl } from "../lib/connectionUrl";
import { ENGINES } from "../lib/engines";
import { ENVIRONMENTS, type AppError, type Connection, type Engine, type Environment, type SshAuth, type SslMode } from "../lib/types";
import { useApp } from "../store";
import { Modal } from "./Modal";

const SSL_MODES: Record<SslMode, string> = {
  disable: "Tanpa enkripsi.",
  prefer: "Dienkripsi kalau server mendukung.",
  require: "Wajib dienkripsi, sertifikat tidak diperiksa.",
  "verify-ca": "Wajib dienkripsi, penerbit sertifikat diperiksa.",
  "verify-full": "Wajib dienkripsi, penerbit dan nama host diperiksa.",
};

const SSH_AUTHS: Record<SshAuth, string> = {
  key: "Private key",
  agent: "SSH agent",
  password: "Password",
};

interface Draft extends Omit<Connection, "port" | "ssh"> {
  port: string;
  ssh: boolean;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshAuth: SshAuth;
  sshKeyPath: string;
}

const EMPTY: Draft = {
  id: "",
  name: "",
  engine: "postgres",
  host: "localhost",
  port: "5432",
  user: "",
  database: "",
  databases: null,
  sslMode: "prefer",
  caPath: null,
  environment: "lokal",
  readOnly: false,
  ssh: false,
  sshHost: "",
  sshPort: "22",
  sshUser: "",
  sshAuth: "key",
  sshKeyPath: "~/.ssh/id_ed25519",
};

function toDraft({ ssh, port, ...rest }: Connection): Draft {
  const draft = { ...EMPTY, ...rest, port: String(port) };
  if (!ssh) return draft;
  return {
    ...draft,
    ssh: true,
    sshHost: ssh.host,
    sshPort: String(ssh.port),
    sshUser: ssh.user,
    sshAuth: ssh.auth,
    sshKeyPath: ssh.keyPath ?? EMPTY.sshKeyPath,
  };
}

const isPort = (text: string) => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 65535;

type Errors = Partial<Record<keyof Draft, string>>;
type Status = {
  kind: "idle" | "testing" | "saving" | "ok" | "error";
  text: string;
  /** Sidik jari server SSH yang belum dikenal, menunggu persetujuan. */
  fingerprint?: string;
};
const IDLE: Status = { kind: "idle", text: "" };

function validate(draft: Draft, connections: Connection[]): Errors {
  const errors: Errors = {};
  if (!draft.name.trim()) errors.name = "Isi nama koneksi.";
  else if (connections.some((item) => item.name === draft.name.trim() && item.id !== draft.id)) {
    errors.name = "Nama ini sudah dipakai.";
  }
  if (!draft.host.trim()) errors.host = "Isi host, misalnya localhost.";
  if (!isPort(draft.port)) errors.port = "Port 1 sampai 65535.";
  if (!draft.user.trim()) errors.user = "Isi user database.";
  if (ENGINES[draft.engine].databaseRequired && !draft.database.trim()) errors.database = "Isi nama database.";
  if (draft.ssh) {
    if (!draft.sshHost.trim()) errors.sshHost = "Isi host SSH.";
    if (!isPort(draft.sshPort)) errors.sshPort = "Port 1 sampai 65535.";
    if (!draft.sshUser.trim()) errors.sshUser = "Isi user SSH.";
    if (draft.sshAuth === "key" && !draft.sshKeyPath.trim()) errors.sshKeyPath = "Isi lokasi private key.";
  }
  return errors;
}

function toConnection(draft: Draft): Connection {
  const { ssh, sshHost, sshPort, sshUser, sshAuth, sshKeyPath, ...rest } = draft;
  return {
    ...rest,
    name: draft.name.trim(),
    host: draft.host.trim(),
    port: Number(draft.port),
    user: draft.user.trim(),
    database: draft.database.trim(),
    caPath: draft.caPath?.trim() || null,
    ssh: ssh
      ? {
          host: sshHost.trim(),
          port: Number(sshPort),
          user: sshUser.trim(),
          auth: sshAuth,
          keyPath: sshAuth === "key" ? sshKeyPath.trim() : null,
        }
      : null,
  };
}

function explain(error: AppError, draft: Draft): string {
  if (/refused/i.test(error.message)) {
    return `Koneksi ditolak di ${draft.host}:${draft.port}. Cek apakah server berjalan dan port-nya benar.`;
  }
  return [error.message, error.detail].filter(Boolean).join(" ");
}

export function ConnectionDialog({ id }: { id: string | null }) {
  const connections = useApp((state) => state.connections);
  const [draft, setDraft] = useState<Draft>(() => {
    const saved = connections.find((connection) => connection.id === id);
    return saved ? toDraft(saved) : EMPTY;
  });
  /** null berarti password tidak disentuh, jadi yang tersimpan tetap dipakai. */
  const [password, setPassword] = useState<string | null>(null);
  /** Password SSH atau passphrase. null berarti tidak disentuh. */
  const [sshSecret, setSshSecret] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<Status>(IDLE);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const attempt = useRef(0);
  const busy = status.kind === "testing" || status.kind === "saving";
  const verify = draft.sslMode === "verify-ca" || draft.sslMode === "verify-full";

  const change = (fields: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...fields }));
    setErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(fields) as (keyof Draft)[]) delete next[key];
      return next;
    });
    attempt.current++; // Hasil test untuk isian lama tidak berlaku lagi.
    setStatus(IDLE);
  };

  const changeEngine = (engine: Engine) => {
    // Port yang masih bawaan ikut berganti, port yang diisi sendiri dibiarkan.
    const usesDefaultPort = draft.port === String(ENGINES[draft.engine].port);
    change({ engine, port: usesDefaultPort ? String(ENGINES[engine].port) : draft.port });
    setErrors({});
  };

  const savedSsh = connections.find((connection) => connection.id === id)?.ssh;
  /** Cara login lain butuh rahasia lain, jadi yang tersimpan tidak dipakai lagi. */
  const sshReplaced = !savedSsh || !draft.ssh || savedSsh.auth !== draft.sshAuth;
  const secrets = { password, sshSecret: sshSecret ?? (sshReplaced ? "" : null) };

  const check = (ignore: (keyof Draft)[] = []): boolean => {
    const found = validate(draft, connections);
    for (const key of ignore) delete found[key];
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) form.current?.querySelector<HTMLElement>(`#field-${first}`)?.focus();
    return !first;
  };

  const test = async () => {
    if (!check(["name"])) return;
    const current = ++attempt.current;
    setStatus({ kind: "testing", text: `Menghubungi ${draft.host}:${draft.port}${draft.ssh ? ` lewat ${draft.sshHost}` : ""}…` });
    try {
      const version = await testConnection(toConnection(draft), secrets);
      if (attempt.current === current) setStatus({ kind: "ok", text: `Terhubung ke ${version}.` });
    } catch (error) {
      if (attempt.current !== current) return;
      const failure = toAppError(error);
      const fingerprint = failure.kind === "untrustedHost" ? (failure.detail ?? undefined) : undefined;
      setStatus({ kind: "error", text: explain(failure, draft), fingerprint });
    }
  };

  const trust = async (fingerprint: string) => {
    setStatus({ kind: "testing", text: "Menyimpan sidik jari…" });
    try {
      await trustHost(toConnection(draft), fingerprint);
      await test();
    } catch (error) {
      setStatus({ kind: "error", text: explain(toAppError(error), draft) });
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !check()) return;
    setStatus({ kind: "saving", text: "Menyimpan…" });
    try {
      await saveConnection(toConnection(draft), secrets);
      openDialog(null);
    } catch (error) {
      setStatus({ kind: "error", text: toAppError(error).message });
    }
  };

  const remove = async () => {
    try {
      await deleteConnection(draft.id);
      openDialog(null);
    } catch (error) {
      setConfirmDelete(false);
      setStatus({ kind: "error", text: toAppError(error).message });
    }
  };

  type TextKey = "name" | "host" | "port" | "user" | "database" | "sshHost" | "sshPort" | "sshUser" | "sshKeyPath";
  const text = (key: TextKey, label: string, size: string, placeholder = "", hint?: string) => (
    <Field id={key} label={label} size={size} error={errors[key]} hint={hint}>
      {(props) => (
        <input
          {...props}
          value={draft[key]}
          placeholder={placeholder}
          inputMode={key === "port" || key === "sshPort" ? "numeric" : undefined}
          autoFocus={key === "name"}
          onChange={(event) => change({ [key]: event.target.value })}
        />
      )}
    </Field>
  );

  return (
    <Modal icon={Database} title="Koneksi database" wide environment={draft.environment}>
      <div className="connection-dialog">
        <nav aria-label="Daftar koneksi">
          {connections.map((connection) => (
            <button
              key={connection.id}
              type="button"
              data-env={connection.environment}
              aria-current={connection.id === id}
              onClick={() => openDialog({ kind: "connection", id: connection.id })}
            >
              <Database className="conn" aria-hidden />
              <span>{connection.name}</span>
            </button>
          ))}
          <button type="button" aria-current={id === null} onClick={() => openDialog({ kind: "connection", id: null })}>
            <Plus aria-hidden />
            Koneksi baru
          </button>
        </nav>
        <form className="content" id="connection-form" ref={form} noValidate onSubmit={(event) => void save(event)}>
          <fieldset>
            <legend>Server</legend>
            <div className="fields">
              <div className="field full">
                <div className="segments">
                  {(Object.keys(ENGINES) as Engine[]).map((engine) => (
                    <label key={engine}>
                      <input
                        type="radio"
                        name="engine"
                        checked={draft.engine === engine}
                        onChange={() => changeEngine(engine)}
                      />
                      {ENGINES[engine].label}
                    </label>
                  ))}
                </div>
              </div>
              {!id && (
                <Field id="url" label="Tempel URL koneksi (opsional)" size="full" hint="Isian di bawah terisi otomatis dari URL.">
                  {(props) => (
                    <input
                      {...props}
                      placeholder={ENGINES[draft.engine].urlExample}
                      onChange={(event) => {
                        const parsed = parseConnectionUrl(event.target.value);
                        if (!parsed) return;
                        const { port, ...fields } = parsed.fields;
                        change({ ...fields, port: String(port), name: draft.name || (fields.database ?? "") });
                        if (parsed.password) setPassword(parsed.password);
                      }}
                    />
                  )}
                </Field>
              )}
              {text("name", "Nama koneksi", "full", "toko_dev")}
              {text("host", "Host", "wide", "", draft.ssh ? "Dilihat dari server SSH, bukan dari komputer ini." : undefined)}
              {text("port", "Port", "narrow")}
              {text("user", "User", "half")}
              <Field id="password" label="Password" size="half" hint="Disimpan di Keychain, bukan di file config.">
                {(props) => (
                  <input
                    {...props}
                    type="password"
                    autoComplete="new-password"
                    value={password ?? ""}
                    placeholder={id ? "Tidak diubah" : ""}
                    onChange={(event) => {
                      // Mengosongkan lagi isian di koneksi lama berarti batal mengganti password.
                      setPassword(event.target.value || (id ? null : ""));
                      attempt.current++;
                      setStatus(IDLE);
                    }}
                  />
                )}
              </Field>
              {text("database", ENGINES[draft.engine].databaseRequired ? "Database" : "Database (opsional)", "full")}
            </div>
          </fieldset>
          <fieldset>
            <legend>Keamanan</legend>
            <div className="fields">
              <Field id="sslMode" label="Mode SSL" size={verify ? "half" : "full"} hint={SSL_MODES[draft.sslMode]}>
                {(props) => (
                  <select {...props} value={draft.sslMode} onChange={(event) => change({ sslMode: event.target.value as SslMode })}>
                    {Object.keys(SSL_MODES).map((mode) => (
                      <option key={mode}>{mode}</option>
                    ))}
                  </select>
                )}
              </Field>
              {verify && (
                <Field id="caPath" label="File CA (opsional)" size="half" hint="Kosongkan untuk memakai CA bawaan macOS.">
                  {(props) => (
                    <input
                      {...props}
                      value={draft.caPath ?? ""}
                      placeholder="~/certs/ca.pem"
                      onChange={(event) => change({ caPath: event.target.value })}
                    />
                  )}
                </Field>
              )}
              <label className="check">
                <input type="checkbox" checked={draft.ssh} onChange={(event) => change({ ssh: event.target.checked })} />
                Lewat SSH tunnel
              </label>
            </div>
          </fieldset>
          {draft.ssh && (
            <fieldset>
              <legend>SSH tunnel</legend>
              <div className="fields">
                {text("sshHost", "Host SSH", "wide", "bastion.example.com")}
                {text("sshPort", "Port SSH", "narrow")}
                {text("sshUser", "User SSH", "half", "deploy")}
                <Field id="sshAuth" label="Cara login" size="half">
                  {(props) => (
                    <select
                      {...props}
                      value={draft.sshAuth}
                      onChange={(event) => {
                        setSshSecret(null);
                        change({ sshAuth: event.target.value as SshAuth });
                      }}
                    >
                      {(Object.keys(SSH_AUTHS) as SshAuth[]).map((auth) => (
                        <option key={auth} value={auth}>
                          {SSH_AUTHS[auth]}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {draft.sshAuth === "key" && text("sshKeyPath", "Private key", "half")}
                {draft.sshAuth === "agent" ? (
                  <p className="field full">Memakai key yang sudah ditambahkan dengan ssh-add.</p>
                ) : (
                  <Field
                    id="sshSecret"
                    label={draft.sshAuth === "key" ? "Passphrase (kalau ada)" : "Password SSH"}
                    size={draft.sshAuth === "key" ? "half" : "full"}
                    hint="Disimpan di Keychain."
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="password"
                        autoComplete="new-password"
                        value={sshSecret ?? ""}
                        placeholder={sshReplaced ? "" : "Tidak diubah"}
                        onChange={(event) => {
                          setSshSecret(event.target.value || null);
                          attempt.current++;
                          setStatus(IDLE);
                        }}
                      />
                    )}
                  </Field>
                )}
              </div>
            </fieldset>
          )}
          <fieldset>
            <legend>Lingkungan</legend>
            <div className="fields">
              <div className="field full">
                <div className="segments">
                  {(Object.keys(ENVIRONMENTS) as Environment[]).map((environment) => (
                    <label key={environment} data-env={environment}>
                      <input
                        type="radio"
                        name="environment"
                        checked={draft.environment === environment}
                        onChange={() =>
                          change({ environment, readOnly: environment === "prod" ? true : draft.readOnly })
                        }
                      />
                      <Database className="conn" aria-hidden />
                      {ENVIRONMENTS[environment]}
                    </label>
                  ))}
                </div>
                <small>Menentukan warna tombol Jalankan, kursor, tab, dan status bar.</small>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.readOnly}
                  onChange={(event) => change({ readOnly: event.target.checked })}
                />
                Buka sebagai read-only
              </label>
            </div>
          </fieldset>
        </form>
      </div>
      {confirmDelete ? (
        <div className="actions">
          <p className="result error" role="alert">
            <WarningCircle aria-hidden />
            <span>Hapus koneksi {draft.name}? Password di Keychain, semua console, dan riwayat query miliknya ikut dihapus.</span>
          </p>
          <button type="button" className="bordered" autoFocus onClick={() => setConfirmDelete(false)}>
            Batal
          </button>
          <button type="button" className="bordered" onClick={() => void remove()}>
            <Trash aria-hidden />
            Hapus koneksi
          </button>
        </div>
      ) : status.fingerprint ? (
        <div className="actions">
          <div className="result" role="alert">
            <ShieldCheck aria-hidden />
            <span>
              Server SSH {draft.sshHost}:{draft.sshPort} belum dikenal. Cocokkan sidik jari ini dengan yang diberikan admin
              server sebelum mempercayainya.
              <small>{status.fingerprint}</small>
            </span>
          </div>
          <button type="button" className="bordered" autoFocus onClick={() => setStatus(IDLE)}>
            Batal
          </button>
          <button type="button" className="bordered" onClick={() => void trust(status.fingerprint!)}>
            <ShieldCheck aria-hidden />
            Percayai server ini
          </button>
        </div>
      ) : (
        <div className="actions">
          <button type="button" className="bordered" disabled={busy} onClick={() => void test()}>
            <PlugsConnected aria-hidden />
            Test koneksi
          </button>
          <p className={`result ${status.kind}`} role="status">
            {status.kind === "ok" && <CheckCircle aria-hidden />}
            {status.kind === "error" && <WarningCircle aria-hidden />}
            <span>{status.text}</span>
          </p>
          {id && (
            <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>
              <Trash aria-hidden />
              Hapus
            </button>
          )}
          <button type="button" className="bordered" onClick={() => openDialog(null)}>
            Batal
          </button>
          <button type="submit" form="connection-form" className="primary" disabled={busy}>
            <Check aria-hidden />
            Simpan
          </button>
        </div>
      )}
    </Modal>
  );
}

interface ControlProps {
  id: string;
  "aria-invalid": boolean | undefined;
  "aria-describedby": string | undefined;
  spellCheck: false;
  autoComplete: string;
  autoCorrect: string;
  autoCapitalize: string;
}

function Field(props: {
  id: string;
  label: string;
  size: string;
  error?: string;
  hint?: string;
  children: (control: ControlProps) => ReactNode;
}) {
  const { id, label, size, error, hint, children } = props;
  const note = error ?? hint;
  return (
    <div className={`field ${size}`}>
      <label htmlFor={`field-${id}`}>{label}</label>
      {children({
        id: `field-${id}`,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": note ? `note-${id}` : undefined,
        spellCheck: false,
        autoComplete: "off",
        autoCorrect: "off",
        autoCapitalize: "off",
      })}
      {note && (
        <small id={`note-${id}`} className={error ? "error" : undefined}>
          {note}
        </small>
      )}
    </div>
  );
}
