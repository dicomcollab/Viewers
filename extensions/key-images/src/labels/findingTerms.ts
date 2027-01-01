/**
 * Suggested names for a drawn shape. These are suggestions only: any text can
 * be typed.
 *
 * Echo terms follow the ASE guideline for adult echocardiography reporting
 * (J Am Soc Echocardiogr 2025;38:735-774), which advises full terms over
 * ambiguous abbreviations. Abbreviations are therefore search keys only.
 * Chest terms follow the Fleischner Society glossary for thoracic imaging
 * (Radiology 2024;310:e232558). The general list is common radiology wording.
 */
export type FindingTerm = { label: string; abbr?: string };

export type FindingTermGroup = { title: string; terms: FindingTerm[] };

const term = (label: string, abbr?: string): FindingTerm => ({ label, abbr });

const ECHO_STRUCTURES: FindingTermGroup = {
  title: 'Echo: structures',
  terms: [
    term('Left ventricle', 'LV'),
    term('Right ventricle', 'RV'),
    term('Left atrium', 'LA'),
    term('Right atrium', 'RA'),
    term('Left atrial appendage', 'LAA'),
    term('Interventricular septum', 'IVS'),
    term('Interatrial septum', 'IAS'),
    term('LV posterior wall', 'PW'),
    term('LV outflow tract', 'LVOT'),
    term('Mitral valve', 'MV'),
    term('Aortic valve', 'AoV'),
    term('Tricuspid valve', 'TV'),
    term('Pulmonic valve', 'PV'),
    term('Aortic root'),
    term('Ascending aorta'),
    term('Descending aorta'),
    term('Pulmonary artery', 'PA'),
    term('Inferior vena cava', 'IVC'),
    term('Superior vena cava', 'SVC'),
    term('Pericardium'),
  ],
};

const ECHO_FINDINGS: FindingTermGroup = {
  title: 'Echo: findings',
  terms: [
    term('Thrombus'),
    term('Vegetation'),
    term('Mass'),
    term('Pericardial effusion'),
    term('Pleural effusion'),
    term('Calcification'),
    term('Mitral annular calcification', 'MAC'),
    term('Mitral regurgitation', 'MR'),
    term('Aortic regurgitation', 'AR'),
    term('Tricuspid regurgitation', 'TR'),
    term('Pulmonic regurgitation', 'PR'),
    term('Aortic stenosis', 'AS'),
    term('Mitral stenosis', 'MS'),
    term('Atrial septal defect', 'ASD'),
    term('Ventricular septal defect', 'VSD'),
    term('Patent foramen ovale', 'PFO'),
    term('Aneurysm'),
    term('Hypertrophy'),
    term('Dilatation'),
    term('Pacing lead'),
    term('Prosthetic valve'),
  ],
};

const CHEST: FindingTermGroup = {
  title: 'Chest',
  terms: [
    term('Nodule'),
    term('Mass'),
    term('Consolidation'),
    term('Ground-glass opacity', 'GGO'),
    term('Cavity'),
    term('Cyst'),
    term('Atelectasis'),
    term('Pleural effusion'),
    term('Pneumothorax'),
    term('Emphysema'),
    term('Bulla'),
    term('Bronchiectasis'),
    term('Fibrosis'),
    term('Honeycombing'),
    term('Reticular pattern'),
    term('Tree-in-bud pattern'),
    term('Crazy-paving pattern'),
    term('Mosaic attenuation'),
    term('Lymphadenopathy'),
    term('Pleural plaque'),
    term('Pleural thickening'),
  ],
};

const GENERAL: FindingTermGroup = {
  title: 'General',
  terms: [
    term('Lesion'),
    term('Mass'),
    term('Cyst'),
    term('Calcification'),
    term('Abscess'),
    term('Hematoma'),
    term('Hemorrhage'),
    term('Edema'),
    term('Fracture'),
    term('Stenosis'),
    term('Aneurysm'),
    term('Thrombus'),
    term('Effusion'),
    term('Lymphadenopathy'),
    term('Foreign body'),
    term('Artifact'),
    term('Normal variant'),
  ],
};

const CHEST_FIRST_MODALITIES = ['CT', 'CR', 'DX'];

/** Groups in the order most useful for the modality being viewed. */
export function getTermGroups(modality?: string): FindingTermGroup[] {
  if (modality === 'US') {
    return [ECHO_FINDINGS, ECHO_STRUCTURES, GENERAL];
  }
  if (CHEST_FIRST_MODALITIES.includes(modality)) {
    return [CHEST, GENERAL, ECHO_FINDINGS, ECHO_STRUCTURES];
  }
  return [GENERAL, CHEST, ECHO_FINDINGS, ECHO_STRUCTURES];
}

function matches({ label, abbr }: FindingTerm, query: string): boolean {
  const name = label.toLowerCase();

  return (
    name.startsWith(query) ||
    name.split(/[\s-]+/).some(word => word.startsWith(query)) ||
    Boolean(abbr?.toLowerCase().startsWith(query)) ||
    // Mid-word matches only for longer text: "lv" must not list every "valve".
    (query.length > 3 && name.includes(query))
  );
}

/** Terms matching the typed text. A term listed in two groups appears once. */
export function filterTermGroups(groups: FindingTermGroup[], text: string): FindingTermGroup[] {
  const query = text.trim().toLowerCase();
  const seen = new Set<string>();

  return groups
    .map(group => ({
      title: group.title,
      terms: group.terms.filter(item => {
        if (seen.has(item.label) || (query && !matches(item, query))) {
          return false;
        }
        seen.add(item.label);
        return true;
      }),
    }))
    .filter(group => group.terms.length);
}

/** The listed spelling when the typed text is a known term, else the text itself. */
export function toLabel(groups: FindingTermGroup[], text: string): string {
  const typed = text.trim();
  const known = groups
    .flatMap(group => group.terms)
    .find(item => item.label.toLowerCase() === typed.toLowerCase());

  return known?.label ?? typed;
}
