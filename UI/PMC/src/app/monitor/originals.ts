/**
 * The original files the project team issued (scanned or exported PDFs and the DPR workbook), published with the
 * website under public/assets/docfiles/originals/. Dates are the dates the files were issued (file name, or the
 * date the PDF was produced). The live pages show the same information calculated from the database.
 */
export interface OriginalFile { title: string; note: string; date: string; file: string; kind: 'PDF' | 'Excel'; size: string }

const DIR = 'assets/docfiles/originals/';

// milestone-progress.pdf is the same file as progress-as-per-milestone.pdf (identical content), so it is listed once.
export const ORIGINAL_FILES: OriginalFile[] = [
  { title: 'Daily progress report (master data)', note: 'Daily progress report as issued', date: '2026-12-02', file: DIR + 'daily-progress-report-02-12-2026.pdf', kind: 'PDF', size: '316 KB' },
  { title: 'Daily progress report (master data)', note: 'Excel workbook', date: '2026-11-29', file: DIR + 'daily-progress-report-29-11-2026.xlsx', kind: 'Excel', size: '69 KB' },
  { title: 'Progress as per milestone', note: 'Milestone-wise progress statement', date: '2026-11-28', file: DIR + 'progress-as-per-milestone.pdf', kind: 'PDF', size: '22 KB' },
  { title: 'Milestones as per contract', note: 'Contract milestones, value and target dates', date: '2026-11-28', file: DIR + 'milestones-as-per-contract.pdf', kind: 'PDF', size: '13 KB' },
  { title: 'Payment schedule', note: 'Micro billing payment schedule (Schedule-H)', date: '2026-10-28', file: DIR + 'payment-schedule.pdf', kind: 'PDF', size: '2.1 MB' },
  { title: 'About the project', note: 'Project profile', date: '2026-12-02', file: DIR + 'about-the-project.pdf', kind: 'PDF', size: '14.1 MB' },
];

/** an original file by its file name (without the folder) */
export const original = (name: string): OriginalFile => ORIGINAL_FILES.find(f => f.file.endsWith('/' + name))!;
