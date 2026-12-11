import type { PdfPageData, PdfTextItem } from '#lib/pdf/pdf-reader';

export type PhotoExtractionStatus = 'complete' | 'missing-box-id';

export interface ExtractedPhoto {
	id: string;
	sourcePage: number;
	room: string;
	caption: string;
	captionY: number;
	boxId: string | null;
	extractionStatus: PhotoExtractionStatus;
}

interface TextLine {
	y: number;
	items: PdfTextItem[];
}

const LINE_Y_TOLERANCE = 1.5;
const BOX_ID_PATTERN = /^Smith-\d+$/;

const EXPECTED_CAPTION_OFFSETS = [24.97, 43.06];
const CAPTION_OFFSET_TOLERANCE = 2.5;
const MAX_HORIZONTAL_OFFSET = 10;

const EXPECTED_CAPTION_Y_POSITIONS = [561, 424, 287, 150];
const CAPTION_Y_TOLERANCE = 3;

function groupIntoLines(items: PdfTextItem[]): TextLine[] {
	const lines: TextLine[] = [];

	for (const item of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
		if (!item.str.trim()) continue;

		let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= LINE_Y_TOLERANCE);

		if (!line) {
			line = { y: item.y, items: [] };
			lines.push(line);
		}

		line.items.push(item);
	}

	for (const line of lines) {
		line.items.sort((a, b) => a.x - b.x);
	}

	return lines;
}

function getLineText(line: TextLine): string {
	let result = '';
	let previousItem: PdfTextItem | null = null;

	for (const item of line.items) {
		const text = item.str;

		if (!text) continue;

		if (previousItem) {
			const previousRight = previousItem.x + previousItem.width;
			const gap = item.x - previousRight;

			if (gap > 1.5 && !result.endsWith(' ')) {
				result += ' ';
			}
		}

		result += text;
		previousItem = item;
	}

	return result.replace(/\s+/g, ' ').trim();
}

function extractRoom(lines: TextLine[]): string | null {
	const headingLine = lines.find((line) => {
		const firstItem = line.items[0];

		return firstItem.x >= 50 && firstItem.x < 200 && line.y >= 610 && line.y <= 650;
	});

	return headingLine ? getLineText(headingLine) : null;
}

function findMatchingBoxId(
	captionLine: TextLine,
	boxIdLines: TextLine[],
	usedBoxIdLines: Set<TextLine>
): TextLine | null {
	const captionX = captionLine.items[0]?.x ?? 0;

	const candidates = boxIdLines
		.filter((boxIdLine) => {
			if (usedBoxIdLines.has(boxIdLine)) return false;

			const boxIdX = boxIdLine.items[0]?.x ?? 0;
			const verticalOffset = boxIdLine.y - captionLine.y;

			return verticalOffset > 0 && Math.abs(boxIdX - captionX) <= MAX_HORIZONTAL_OFFSET;
		})
		.map((boxIdLine) => {
			const verticalOffset = boxIdLine.y - captionLine.y;

			const deviation = Math.min(
				...EXPECTED_CAPTION_OFFSETS.map((expectedOffset) =>
					Math.abs(verticalOffset - expectedOffset)
				)
			);

			return { line: boxIdLine, deviation };
		})
		.filter((candidate) => candidate.deviation <= CAPTION_OFFSET_TOLERANCE)
		.sort((a, b) => a.deviation - b.deviation);

	return candidates[0]?.line ?? null;
}

export function extractPhotosFromPage(page: PdfPageData): ExtractedPhoto[] {
	const lines = groupIntoLines(page.items);
	const room = extractRoom(lines);

	if (!room) return [];

	const photoLines = lines.filter((line) => {
		const firstItem = line.items[0];

		return firstItem.x >= 250 && firstItem.x <= 500 && line.y >= 80;
	});

	const boxIdLines = photoLines.filter((line) => BOX_ID_PATTERN.test(getLineText(line)));

	const captionLines = photoLines.filter((line) => {
		if (BOX_ID_PATTERN.test(getLineText(line))) {
			return false;
		}

		return EXPECTED_CAPTION_Y_POSITIONS.some(
			(expectedY) => Math.abs(line.y - expectedY) <= CAPTION_Y_TOLERANCE
		);
	});

	const usedBoxIdLines = new Set<TextLine>();

	return captionLines.map((captionLine, index) => {
		const matchingBoxIdLine = findMatchingBoxId(captionLine, boxIdLines, usedBoxIdLines);

		if (matchingBoxIdLine) {
			usedBoxIdLines.add(matchingBoxIdLine);
		}

		const caption = getLineText(captionLine);

		return {
			id: `${page.pageNumber}-${index + 1}`,
			sourcePage: page.pageNumber,
			room,
			caption,
			captionY: captionLine.y,
			boxId: matchingBoxIdLine ? getLineText(matchingBoxIdLine) : null,
			extractionStatus: matchingBoxIdLine ? 'complete' : 'missing-box-id'
		};
	});
}
