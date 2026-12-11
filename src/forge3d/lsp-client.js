// LSP JSON-RPC client for an optional user-installed OpenSCAD Language Server.
// Sends textDocument/didOpen and didChange, receives publishDiagnostics.

import { useEffect, useRef, useCallback, useState } from 'react';
import { requireForgeAPI } from './forge-api.js';

let _msgId = 1;
function nextId() { return _msgId++; }

const DEFAULT_LSP_STATUS = {
  state: 'unavailable',
  path: null,
  source: null,
  message: null,
};

/**
 * useLSP — React hook
 * @param {string} code — current editor content
 * @param {string|null} filePath — current file path (used as document URI)
 * @param {function} onDiagnostics — called with { errors: string[], warnings: string[], markers: object[] }
 */
export function useLSP(code, filePath, onDiagnostics) {
  const forgeAPI = requireForgeAPI();
  const initializeIdRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [lspStatus, setLspStatus] = useState(DEFAULT_LSP_STATUS);
  const openedUriRef = useRef(null);
  const versionRef = useRef(0);
  const changeTimerRef = useRef(null);

  const send = useCallback((msg) => {
    try { forgeAPI.lspSend(msg); } catch (_) {}
  }, [forgeAPI]);

  // Map a file path / null → a stable URI for the LSP
  const getUri = useCallback((fp) => {
    if (fp) return 'file:///' + fp.replace(/\\/g, '/');
    return 'file:///untitled.scad';
  }, []);

  useEffect(() => {
    let active = true;
    forgeAPI.getLspStatus?.().then((status) => {
      if (active && status) setLspStatus(status);
    }).catch(() => {});
    const removeStatusListener = forgeAPI.onLspStatus?.((status) => {
      if (!active || !status) return;
      setLspStatus(status);
      if (status.state !== 'running') setReady(false);
    });
    return () => {
      active = false;
      removeStatusListener?.();
    };
  }, [forgeAPI]);

  // Subscribe on each effect setup, but initialize only when the server is running.
  useEffect(() => {
    if (lspStatus.state !== 'running') return undefined;
    const removeListener = forgeAPI.onLspReceive((msg) => {
      try {
        if (msg.id === initializeIdRef.current && msg.result?.capabilities) {
          send({ jsonrpc: '2.0', method: 'initialized', params: {} });
          setReady(true);
        }
        // Handle diagnostics
        if (msg.method === 'textDocument/publishDiagnostics') {
          const diags = msg.params?.diagnostics ?? [];
          const errors = [];
          const warnings = [];
          const markers = [];
          for (const d of diags) {
            // severity: 1=Error, 2=Warning, 3=Info, 4=Hint
            const startLineNumber = (d.range?.start?.line ?? 0) + 1;
            const startColumn = (d.range?.start?.character ?? 0) + 1;
            const endLineNumber = (d.range?.end?.line ?? d.range?.start?.line ?? 0) + 1;
            const endColumn = (d.range?.end?.character ?? d.range?.start?.character ?? 0) + 1;
            const text = `[line ${startLineNumber}] ${d.message}`;

            markers.push({
              message: d.message,
              severity: d.severity === 1 ? 'error' : d.severity === 2 ? 'warning' : 'info',
              startLineNumber,
              startColumn,
              endLineNumber,
              endColumn: Math.max(startColumn + 1, endColumn),
            });

            if (d.severity === 1) errors.push(text);
            else warnings.push(text);
          }
          onDiagnostics({ errors, warnings, markers });
        }
      } catch (_) {}
    });
    if (initializeIdRef.current === null) {
      initializeIdRef.current = nextId();
      send({
        jsonrpc: '2.0',
        id: initializeIdRef.current,
        method: 'initialize',
        params: {
          processId: null,
          rootUri: null,
          capabilities: { textDocument: { publishDiagnostics: { relatedInformation: false } } },
        },
      });
    }
    return removeListener;
  }, [forgeAPI, lspStatus.state, onDiagnostics, send]);

  // Open / reopen document when filePath changes
  useEffect(() => {
    if (!ready) return;
    const uri = getUri(filePath);

    if (openedUriRef.current && openedUriRef.current !== uri) {
      // Close old document
      send({
        jsonrpc: '2.0',
        method: 'textDocument/didClose',
        params: { textDocument: { uri: openedUriRef.current } },
      });
    }

    versionRef.current = 1;
    openedUriRef.current = uri;

    send({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri,
          languageId: 'openscad',
          version: versionRef.current,
          text: code,
        },
      },
    });
  }, [filePath, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Send didChange on code edits (throttled 300ms)
  useEffect(() => {
    if (!ready) return;
    if (!openedUriRef.current) return;

    clearTimeout(changeTimerRef.current);
    changeTimerRef.current = setTimeout(() => {
      versionRef.current += 1;
      send({
        jsonrpc: '2.0',
        method: 'textDocument/didChange',
        params: {
          textDocument: {
            uri: openedUriRef.current,
            version: versionRef.current,
          },
          contentChanges: [{ text: code }],
        },
      });
    }, 300);

    return () => clearTimeout(changeTimerRef.current);
  }, [code, filePath, ready, send]);

  return { ready, status: lspStatus };
}
