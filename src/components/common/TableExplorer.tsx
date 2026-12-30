import React, { useEffect, useRef, useState } from 'react';
import { Copy, ListChecks, Pencil, X } from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';

interface TableSelection {
  table: HTMLTableElement;
  rows: HTMLTableRowElement[];
  anchor: HTMLTableRowElement | null;
}

interface ContextMenuPosition {
  x: number;
  y: number;
}

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [contenteditable="true"]';

function getTargetElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function getSelectableRow(target: EventTarget | null) {
  const element = getTargetElement(target);
  const row = element?.closest('tr');
  const table = row?.closest('table');
  if (!row || !table || !row.closest('tbody')) return null;
  if (table.closest('#thermal-receipt-print, [data-table-explorer="off"]')) return null;
  if (row.cells.length === 1 && row.cells[0].colSpan > 1) return null;

  return { element, row, table };
}

function getDataRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr')).filter(
    (row) => row.cells.length > 0 && !(row.cells.length === 1 && row.cells[0].colSpan > 1)
  );
}

function getCellText(cell: HTMLTableCellElement): string {
  const copy = cell.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(INTERACTIVE_SELECTOR).forEach((element) => element.remove());
  return (copy.innerText || copy.textContent || '').replace(/\s+/g, ' ').trim();
}

export const TableExplorer: React.FC = () => {
  const { showToast } = useToast();
  const selectionRef = useRef<TableSelection | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuPosition | null>(null);

  useEffect(() => {
    const clearSelection = () => {
      selectionRef.current?.rows.forEach((row) => {
        row.classList.remove('table-explorer-selected');
        row.removeAttribute('aria-selected');
      });
      selectionRef.current = null;
      setSelectedCount(0);
      setContextMenu(null);
    };

    const setSelection = (
      table: HTMLTableElement,
      rows: HTMLTableRowElement[],
      anchor: HTMLTableRowElement | null
    ) => {
      selectionRef.current?.rows.forEach((row) => {
        row.classList.remove('table-explorer-selected');
        row.removeAttribute('aria-selected');
      });

      const selectedRows = Array.from(new Set(rows)).filter((row) => row.isConnected);
      selectedRows.forEach((row) => {
        row.classList.add('table-explorer-selected');
        row.setAttribute('aria-selected', 'true');
      });
      selectionRef.current = { table, rows: selectedRows, anchor };
      setSelectedCount(selectedRows.length);
    };

    const selectAllRows = (table: HTMLTableElement) => {
      const rows = getDataRows(table);
      setSelection(table, rows, rows[0] || null);
      setContextMenu(null);
    };

    const handleClick = (event: MouseEvent) => {
      const element = getTargetElement(event.target);
      if (!element) return;

      if (element.closest('[data-table-explorer-ui]')) return;

      const target = getSelectableRow(event.target);
      if (!target) {
        if (!element.closest('table')) clearSelection();
        setContextMenu(null);
        return;
      }

      setContextMenu(null);
      if (target.element?.closest(INTERACTIVE_SELECTOR)) {
        clearSelection();
        return;
      }

      const current = selectionRef.current;
      const currentRows =
        current?.table === target.table ? current.rows.filter((row) => row.isConnected) : [];
      let nextRows: HTMLTableRowElement[];
      let anchor = current?.table === target.table ? current.anchor : null;

      if (event.shiftKey) {
        const allRows = getDataRows(target.table);
        const anchorIndex = anchor ? allRows.indexOf(anchor) : -1;
        const targetIndex = allRows.indexOf(target.row);
        if (anchorIndex < 0 || targetIndex < 0) {
          anchor = target.row;
          nextRows = [target.row];
        } else {
          const range = allRows.slice(
            Math.min(anchorIndex, targetIndex),
            Math.max(anchorIndex, targetIndex) + 1
          );
          nextRows = event.ctrlKey || event.metaKey ? [...currentRows, ...range] : range;
        }
      } else if (event.ctrlKey || event.metaKey) {
        anchor = target.row;
        nextRows = currentRows.includes(target.row)
          ? currentRows.filter((row) => row !== target.row)
          : [...currentRows, target.row];
      } else {
        anchor = target.row;
        nextRows = [target.row];
      }

      setSelection(target.table, nextRows, anchor);
    };

    const handleContextMenu = (event: MouseEvent) => {
      const target = getSelectableRow(event.target);
      if (!target || target.element?.closest(INTERACTIVE_SELECTOR)) return;

      event.preventDefault();
      const current = selectionRef.current;
      if (current?.table !== target.table || !current.rows.includes(target.row)) {
        setSelection(target.table, [target.row], target.row);
      }
      setContextMenu({
        x: Math.max(8, Math.min(event.clientX, window.innerWidth - 224)),
        y: Math.max(8, Math.min(event.clientY, window.innerHeight - 164)),
      });
    };

    const dispatchEditEvent = (table: HTMLTableElement, row: HTMLTableRowElement) => {
      setSelection(table, [row], row);
      document.dispatchEvent(
        new CustomEvent('table-explorer:edit', {
          detail: { table, row },
        })
      );
    };

    const handleDoubleClick = (event: MouseEvent) => {
      const target = getSelectableRow(event.target);
      if (!target || target.element?.closest(INTERACTIVE_SELECTOR)) return;
      dispatchEditEvent(target.table, target.row);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const element = getTargetElement(event.target);
      if (event.key === 'Escape') {
        setContextMenu(null);
        if (!element?.closest('input, textarea, select, [contenteditable="true"]')) clearSelection();
        return;
      }

      if (
        selectionRef.current &&
        (event.key === 'Enter' || event.key === 'F2') &&
        !element?.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        event.preventDefault();
        const selectedRow = selectionRef.current.rows[0];
        if (selectedRow) dispatchEditEvent(selectionRef.current.table, selectedRow);
        return;
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'a' &&
        !element?.closest('input, textarea, select, [contenteditable="true"]') &&
        selectionRef.current
      ) {
        event.preventDefault();
        selectAllRows(selectionRef.current.table);
      }
    };

    document.addEventListener('click', handleClick);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('dblclick', handleDoubleClick);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('click', handleClick);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('dblclick', handleDoubleClick);
      document.removeEventListener('keydown', handleKeyDown);
      selectionRef.current?.rows.forEach((row) => {
        row.classList.remove('table-explorer-selected');
        row.removeAttribute('aria-selected');
      });
      selectionRef.current = null;
    };
  }, []);

  const copySelectedRows = async () => {
    const rows = selectionRef.current?.rows.filter((row) => row.isConnected) || [];
    if (rows.length === 0) return;

    const text = rows.map((row) => Array.from(row.cells).map(getCellText).join('\t')).join('\n');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Le presse-papiers n’est pas disponible.');
      await navigator.clipboard.writeText(text);
      showToast('Lignes copiées', `${rows.length} ligne(s) copiée(s) dans le presse-papiers.`, 'success');
    } catch (error) {
      showToast(
        'Copie impossible',
        error instanceof Error ? error.message : 'Accès au presse-papiers refusé.',
        'error'
      );
    }
    setContextMenu(null);
  };

  const clearCurrentSelection = () => {
    selectionRef.current?.rows.forEach((row) => {
      row.classList.remove('table-explorer-selected');
      row.removeAttribute('aria-selected');
    });
    selectionRef.current = null;
    setSelectedCount(0);
    setContextMenu(null);
  };

  const editSelectedRow = () => {
    const selection = selectionRef.current;
    const row = selection?.rows[0];
    if (!selection || !row) return;
    document.dispatchEvent(
      new CustomEvent('table-explorer:edit', {
        detail: { table: selection.table, row },
      })
    );
    setContextMenu(null);
  };

  const selectCurrentTable = () => {
    const selection = selectionRef.current;
    if (!selection) return;
    const rows = getDataRows(selection.table);
    selection.rows.forEach((row) => {
      row.classList.remove('table-explorer-selected');
      row.removeAttribute('aria-selected');
    });
    rows.forEach((row) => {
      row.classList.add('table-explorer-selected');
      row.setAttribute('aria-selected', 'true');
    });
    selectionRef.current = { table: selection.table, rows, anchor: rows[0] || null };
    setSelectedCount(rows.length);
    setContextMenu(null);
  };

  return (
    <>
      {selectedCount > 0 && (
        <div
          data-table-explorer-ui
          className="app-theme-scope fixed bottom-5 left-1/2 z-[80] flex max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2 shadow-2xl"
          role="toolbar"
          aria-label="Actions sur les lignes sélectionnées"
        >
          <span className="whitespace-nowrap px-1 text-xs font-bold text-[#071F49]" aria-live="polite">
            {selectedCount} sélectionnée{selectedCount > 1 ? 's' : ''}
          </span>
          <span className="hidden whitespace-nowrap text-[10px] text-slate-500 md:inline">
            Ctrl/Cmd + clic : ajouter · Maj + clic : plage · F2/Entrée : ouvrir
          </span>
          <button
            type="button"
            onClick={() => void copySelectedRows()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0875F9] px-3 py-2 text-xs font-bold text-white hover:bg-[#0662D4]"
            title="Copier les lignes sélectionnées"
          >
            <Copy className="h-3.5 w-3.5" />
            Copier
          </button>
          <button
            type="button"
            onClick={selectCurrentTable}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-[#071F49] hover:bg-slate-50"
            title="Sélectionner toutes les lignes de ce tableau"
          >
            <ListChecks className="h-3.5 w-3.5" />
            Tout
          </button>
          <button
            type="button"
            onClick={clearCurrentSelection}
            className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-[#071F49]"
            title="Effacer la sélection"
            aria-label="Effacer la sélection"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {contextMenu && (
        <div
          data-table-explorer-ui
          role="menu"
          onContextMenu={(event) => event.preventDefault()}
          className="app-theme-scope fixed z-[85] min-w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={editSelectedRow}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#071F49] hover:bg-blue-50"
          >
            <Pencil className="h-3.5 w-3.5 text-[#0875F9]" />
            Ouvrir / modifier
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void copySelectedRows()}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#071F49] hover:bg-blue-50"
          >
            <Copy className="h-3.5 w-3.5 text-[#0875F9]" />
            Copier les lignes sélectionnées
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={selectCurrentTable}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#071F49] hover:bg-blue-50"
          >
            <ListChecks className="h-3.5 w-3.5 text-[#0875F9]" />
            Sélectionner tout le tableau
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={clearCurrentSelection}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-slate-600 hover:bg-slate-100"
          >
            <X className="h-3.5 w-3.5" />
            Effacer la sélection
          </button>
        </div>
      )}
    </>
  );
};
