import assert from 'node:assert/strict'
import test from 'node:test'
import { clip, simplify } from '../src/borders.ts'

test('lines are cut at the edges of a square', () => {
	assert.deepEqual(
		clip(
			[
				[-5, 5],
				[15, 5],
			],
			10,
		),
		[
			[
				[0, 5],
				[10, 5],
			],
		],
	)
	// out through one side and back in: two parts
	assert.deepEqual(
		clip(
			[
				[5, 5],
				[5, 15],
				[8, 15],
				[8, 5],
			],
			10,
		),
		[
			[
				[5, 5],
				[5, 10],
			],
			[
				[8, 10],
				[8, 5],
			],
		],
	)
	assert.deepEqual(
		clip(
			[
				[-5, 2],
				[-1, 9],
			],
			10,
		),
		[],
	)
	assert.deepEqual(
		clip(
			[
				[-5, 5],
				[5, -5.5],
			],
			10,
		),
		[],
	) // past the corner
	assert.deepEqual(
		clip(
			[
				[1, 1],
				[2, 2],
				[3, 1],
			],
			10,
		),
		[
			[
				[1, 1],
				[2, 2],
				[3, 1],
			],
		],
	)
})

test('points that change nothing are left out', () => {
	assert.deepEqual(
		simplify(
			[
				[0, 0],
				[5, 0.1],
				[10, 0],
			],
			1,
		),
		[
			[0, 0],
			[10, 0],
		],
	)
	assert.deepEqual(
		simplify(
			[
				[0, 0],
				[5, 4],
				[10, 0],
			],
			1,
		),
		[
			[0, 0],
			[5, 4],
			[10, 0],
		],
	)
	// a closed ring keeps its shape
	assert.deepEqual(
		simplify(
			[
				[0, 0],
				[10, 0],
				[10, 10],
				[0, 0],
			],
			1,
		),
		[
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 0],
		],
	)
})
