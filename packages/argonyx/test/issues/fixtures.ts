export const GOOD_ISSUE = `# Add CSV export to the report page

## Problem Statement

Users cannot take report data out of the app.

## Context

The report page is \`src/report/page.ts\`.

## Scope

### In Scope

- Export button on the report page
- CSV writer in \`src/report/csv.ts\` (new)

### Out of Scope

- XLSX export

## Acceptance Criteria

1. Clicking Export downloads a file named report.csv
   Verify: run \`pnpm test report\` and see the export test pass
2. The file has one row per record and a header row
   Verify: open the file and count rows

## Constraints

- Use the existing \`csv-writer\` dependency
  Verify: grep package.json for csv-writer

Dependencies: none
`;

export const REPLACE = (from: string, to: string): string => GOOD_ISSUE.replace(from, to);
