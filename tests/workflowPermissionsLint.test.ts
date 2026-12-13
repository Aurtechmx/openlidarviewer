/**
 * workflowPermissionsLint.test.ts: every workflow job names its own token
 * permissions.
 *
 * Four workflows set `permissions: {}` at the top, so a job there with no
 * `permissions` key gets no token at all and fails only when it first runs.
 * In the other workflows such a job would inherit the top-level grant. Either
 * way the job's access should be stated where the job is.
 */

import { describe, it, expect } from 'vitest';
import {
  jobsWithoutPermissions,
  collectWorkflowPermissionProblems,
  // @ts-expect-error: plain .mjs script, no types
} from '../scripts/lint-workflow-permissions.mjs';

const WORKFLOW = `name: Example

on:
  push:

permissions: {}

jobs:
  # A comment between jobs.
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: echo build

  report:
    runs-on: ubuntu-latest
    needs: build
    permissions: {}
    steps:
      - run: echo report
`;

describe('jobsWithoutPermissions', () => {
  it('passes a workflow where every job has a permissions key', () => {
    expect(jobsWithoutPermissions(WORKFLOW)).toEqual([]);
  });

  it('names a job that has no permissions key', () => {
    const text = `${WORKFLOW}
  deploy:
    runs-on: ubuntu-latest
    steps:
      - run: echo deploy
`;
    expect(jobsWithoutPermissions(text)).toEqual(['deploy']);
  });

  it('does not count a permissions line inside a step or a script', () => {
    const text = `jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: permissions in a step
        with:
          permissions: read
      - run: |
          permissions: {}
`;
    expect(jobsWithoutPermissions(text)).toEqual(['build']);
  });

  it('does not take the top-level permissions key for a job one', () => {
    const text = `on: push
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo build
`;
    expect(jobsWithoutPermissions(text)).toEqual(['build']);
  });

  it('handles a job key with a trailing comment and other indentation', () => {
    const text = `jobs:
    build: # the build
        runs-on: ubuntu-latest
        permissions:
            contents: read
    lint:
        runs-on: ubuntu-latest
`;
    expect(jobsWithoutPermissions(text)).toEqual(['lint']);
  });
});

describe('the repository workflows', () => {
  it('give every job a permissions key', () => {
    const { problems, checked } = collectWorkflowPermissionProblems();
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});
