import React from 'react';

export const RequiredMark: React.FC = () => (
  <span className="text-[#EF4444] font-bold ml-0.5" title="Champ obligatoire" aria-hidden="true">
    *
  </span>
);

/**
 * Validates all [required] inputs/selects/textareas inside a <form> element
 * and returns a clear French message listing missing mandatory fields.
 */
export function validateFormRequiredFields(form: HTMLFormElement): string | null {
  const fields = Array.from(
    form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[required]')
  );
  const missingLabels: string[] = [];
  let firstInvalid: HTMLElement | null = null;

  for (const el of fields) {
    if (el.disabled) continue;

    const rawValue = el.value ?? '';
    const isCheckboxUnchecked = el instanceof HTMLInputElement && el.type === 'checkbox' && !el.checked;
    const isEmpty = isCheckboxUnchecked || rawValue.trim() === '';
    const isInvalid = isEmpty || !el.checkValidity();

    if (isInvalid) {
      if (!firstInvalid) firstInvalid = el;

      let labelEl: Element | null = el.id ? form.querySelector(`label[for="${el.id}"]`) : null;
      if (!labelEl) labelEl = el.closest('label');
      let container: HTMLElement | null = el.parentElement;
      for (let depth = 0; depth < 4 && container && container !== form && !labelEl; depth++) {
        labelEl = container.querySelector(':scope > label');
        container = container.parentElement;
      }
      const rawLabel =
        labelEl?.textContent?.replace(/\*/g, '').trim() ||
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        'Champ requis';

      if (isEmpty) {
        if (!missingLabels.includes(rawLabel)) {
          missingLabels.push(rawLabel);
        }
      } else {
        firstInvalid.focus();
        return `Valeur invalide pour le champ obligatoire « ${rawLabel} » : ${el.validationMessage || 'veuillez vérifier la saisie.'}`;
      }
    }
  }

  if (missingLabels.length > 0) {
    firstInvalid?.focus();
    if (missingLabels.length === 1) {
      return `Veuillez remplir le champ obligatoire (*) : « ${missingLabels[0]} ».`;
    }
    return `Veuillez remplir les champs obligatoires (*) : ${missingLabels.join(', ')}.`;
  }

  return null;
}
