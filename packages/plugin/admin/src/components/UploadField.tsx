import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Button, Field, Flex, ProgressBar, Typography } from '@strapi/design-system';
import { useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { UPLOADS_URL, errorMessage, uploadCompleteUrl, uploadPartUrl, uploadUrl } from '../api';
import { uploadFile } from '../upload/client';
import type {
  OpenedUpload,
  UploadApi,
  UploadOptions,
  UploadProgress,
  UploadState,
} from '../upload/client';
import { readToken } from '../upload/token';
import { formatBytes } from '../utils/format';
import { getTranslation } from '../utils/getTranslation';

const INPUT_ID = 'svk-upload-file';

/** The server the admin's fetch client talks to. */
const backendUrl = () =>
  (window as unknown as { strapi?: { backendURL?: string } }).strapi?.backendURL ?? '';

/** A part is binary, which the admin's fetch client would encode as JSON. */
const putPart: UploadOptions['putPart'] = async (uploadId, n, blob, signal) => {
  const response = await fetch(`${backendUrl()}${uploadPartUrl(uploadId, n)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${readToken()}`,
      'Content-Type': 'application/octet-stream',
    },
    body: blob,
    signal,
  });
  if (response.ok) return;

  const data = await response.json().catch(() => undefined);
  // Shaped like an error of the admin's fetch client, for `errorMessage`.
  throw Object.assign(new Error(`part ${n} was answered with ${response.status}`), {
    status: response.status,
    response: { data },
  });
};

interface Props {
  assetId: number;
  /** Uploaded at once; without it the field asks for the file. */
  file?: File;
  onBusyChange: (busy: boolean) => void;
  onDone: () => void;
}

/** The master of an asset: progress, pause and resume. Unmounting it pauses the upload. */
export const UploadField = ({ assetId, file: initial, onBusyChange, onDone }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const { get, post } = useFetchClient();

  const [file, setFile] = useState<File | null>(initial ?? null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [running, setRunning] = useState(Boolean(initial));
  const [error, setError] = useState<string | null>(null);
  /** The controller of the latest upload; null once the field is gone. */
  const current = useRef<AbortController | null>(null);

  const start = async (source: File) => {
    const controller = new AbortController();
    current.current = controller;
    setRunning(true);
    setError(null);
    onBusyChange(true);

    // The fetch client cuts its requests off on unmount. Opening and completing run on, so that
    // closing the dialog cannot lose the id of a session the server has just opened.
    const uncut = () => ({ signal: new AbortController().signal });
    const api: UploadApi = {
      open: async (input) => (await post<OpenedUpload>(UPLOADS_URL, input, uncut())).data,
      status: async (id) => (await get<UploadState>(uploadUrl(id))).data,
      complete: async (id) => {
        await post(uploadCompleteUrl(id), {}, uncut());
      },
    };
    let done = false;
    try {
      await uploadFile({
        file: source,
        assetId,
        api,
        putPart,
        // The admin's fetch client renews an expired token on the way.
        refresh: (id) => get(uploadUrl(id)),
        storage: localStorage,
        onProgress: setProgress,
        signal: controller.signal,
      });
      done = true;
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err, t('upload.error')));
    }
    if (current.current !== controller) return;
    setRunning(false);
    onBusyChange(false);
    if (done) onDone();
  };

  useEffect(() => {
    // Deferred, so that the extra mount of StrictMode does not start a second upload.
    const timer = initial ? setTimeout(() => void start(initial)) : undefined;
    return () => {
      clearTimeout(timer);
      current.current?.abort();
      current.current = null;
    };
    // Only the mount starts an upload by itself.
  }, []);

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    setFile(chosen);
    setProgress(null);
    void start(chosen);
  };

  const percent = progress?.percent ?? 0;

  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      {!initial && (
        <Field.Root id={INPUT_ID} name="master" hint={t('upload.hint')}>
          <Field.Label>{t('upload.file')}</Field.Label>
          <input id={INPUT_ID} type="file" accept="video/*" disabled={running} onChange={choose} />
          <Field.Hint />
        </Field.Root>
      )}
      {file && (
        <>
          <ProgressBar value={percent} aria-label={t('upload.progress')} />
          <Typography variant="pi" textColor="neutral600">
            {t('upload.sent', {
              sent: formatBytes(progress?.sentBytes ?? 0),
              total: formatBytes(file.size),
              percent,
            })}
          </Typography>
        </>
      )}
      {error && (
        <Typography textColor="danger600" role="alert">
          {error}
        </Typography>
      )}
      {file && (
        <Flex>
          {running ? (
            <Button variant="secondary" onClick={() => current.current?.abort()}>
              {t('upload.pause')}
            </Button>
          ) : (
            <Button onClick={() => void start(file)}>{t('upload.resume')}</Button>
          )}
        </Flex>
      )}
    </Flex>
  );
};
