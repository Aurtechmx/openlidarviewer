/** Images in the PDF report: their shape, and one that cannot be read. */
import { it, expect, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';
import {
  generateReport,
} from '../src/report';
import type { ReportInputs } from '../src/report';

function makeInputs(templateId: ReportInputs['templateId']): ReportInputs {
  return {
    templateId,
    branding: {
      organisation: 'Acme Survey Co.',
      author: 'A. Inspector',
      accentColor: '#00b2ff',
      theme: 'light-technical',
      footerNote: 'Confidential — project 8821',
      projectMetadata: {
        client: 'Riverside Holdings',
        project: 'East Levee Survey',
        phase: 'Phase 2 — As-built',
        reference: 'RH-EL-2026-04',
        date: '2026-05-28',
      },
    },
    cover: {
      title: 'Drone LiDAR — Survey Summary',
      subtitle: 'East Levee, Riverside',
      datasetName: 'east-levee-2026-05.copc.laz',
      exportedAt: '2026-05-28T15:30:00.000Z',
    },
    datasetRows: [
      { label: 'Format', value: 'COPC (LAS 1.4, PDRF 6)' },
      { label: 'Points', value: '12,400,000' },
      { label: 'Extent', value: '450 × 320 × 32 m' },
      { label: 'Density', value: '~85 pts/m²' },
      { label: 'CRS', value: 'EPSG:32612 — WGS 84 / UTM zone 12N' },
    ],
    visuals: [],
    annotations: [
      {
        title: 'Crest waypoint',
        type: 'point',
        note: 'Levee crest reference for the QA baseline.',
        position: { x: 12.5, y: 8.3, z: 4.1 },
        createdAt: Date.UTC(2026, 4, 28, 14, 15),
      },
      {
        title: 'Erosion zone',
        type: 'area',
        note: 'Visible scour on the riverside slope.',
        position: { x: 88.0, y: 22.7, z: 2.6 },
        createdAt: Date.UTC(2026, 4, 28, 14, 22),
      },
    ],
    measurements: [
      { name: 'Crest length', kind: 'distance', value: '125.8 m', pointCount: 2 },
      { name: 'Slope grade',  kind: 'grade',    value: '3.4 %',   pointCount: 2 },
      { name: 'Footprint',    kind: 'area',     value: '1,820 m²', pointCount: 5 },
    ],
    technicalNotes:
      'Capture conditions: clear sky, 5 m/s wind.\n' +
      'Calibration: pre- and post-flight static checks within tolerance.',
  };
}

const png= Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAGQAAAPoCAAAAAANEwS2AAAAeUlEQVR4nO3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAlwGKlwABfZ5SzQAAAABJRU5ErkJggg=='), s=>s.charCodeAt(0));
it('a tall image keeps its shape',async()=>{
  const draw = vi.spyOn(PDFPage.prototype,'drawImage');
  try {
    await generateReport({...makeInputs('technical-report'),visuals:[{blob:new Blob([png],{type:'image/png'}),caption:'Area',width:100,height:1000}]});
    const options = draw.mock.calls.find(([image])=>image.width===100 && image.height===1000)?.[1];
    expect(options?.height! / options?.width!).toBeCloseTo(10, 5);
  } finally {draw.mockRestore();}
});
it('an image that cannot be read is named as a missing section',async()=>{
  const result = await generateReport({...makeInputs('technical-report'),visuals:[{blob:new Blob(['damaged'],{type:'image/png'}),caption:'Part',width:10,height:10}]});
  expect(result.failedSections).toContain('visuals');
});
