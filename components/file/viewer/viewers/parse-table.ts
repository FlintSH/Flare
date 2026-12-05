import Papa from 'papaparse'

/**
 * A CSV or TSV file's rows. A tab-separated file names its delimiter; a
 * guess would take the commas inside its cells for the delimiter. A CSV's is
 * detected, so semicolon-separated files read too.
 */
export function parseTable(text: string, delimiter?: '\t'): string[][] {
  return Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: true,
    delimiter: delimiter ?? '',
  }).data
}
