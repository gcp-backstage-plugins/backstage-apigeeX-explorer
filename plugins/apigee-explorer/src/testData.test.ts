import {
  spaceMatrixResponseSchema,
  spacesResponseSchema,
  statusResponseSchema,
} from '@gcp-backstage/backstage-plugin-apigee-explorer-common';
import { matrixAnswer, spacesAnswer, statusAnswer } from './testData';

describe('the answers the screens are tested with', () => {
  it('match the contracts of the API, nothing dropped', () => {
    for (const [schema, answer] of [
      [spaceMatrixResponseSchema, matrixAnswer({ allowed: ['dev'] })],
      [spacesResponseSchema, spacesAnswer()],
      [statusResponseSchema, statusAnswer()],
    ] as const) {
      expect(schema.parse(answer)).toEqual(answer);
    }
  });
});
