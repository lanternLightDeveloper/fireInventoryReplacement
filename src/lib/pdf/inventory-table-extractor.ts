import type { PdfPageData, PdfTextItem } from '#lib/pdf/pdf-reader';

export type InventoryExtractionWarning =
	| 'ambiguous-box-id'
	| 'missing-description'
	| 'missing-quantity'
	| 'missing-status'
	| 'missing-room';

export interface ExtractedInventoryRow {
	id: string;
	sourcePage: number;
	room: string | null;
	itemId: string | null;
	boxId: string | null;
	rawBoxIdText: string | null;
	description: string;
	quantity: string | null;
	status: string | null;
	notes: string | null;
	extractionWarnings: InventoryExtractionWarning[];
}

interface TextLine {
	y: number;
	items: PdfTextItem[];
}

interface RowAnchor {
	y: number;
	descriptionY: number;
}

const LAYOUT = {
	headerY: 585.26,
	rowMinY: 70,

	itemIdMinX: 65,
	itemIdMaxX: 112,

	boxIdMinX: 112,
	boxIdMaxX: 160,

	descriptionMinX: 160,
	descriptionMaxX: 296,

	quantityMinX: 285,
	quantityMaxX: 330,

	statusMinX: 325,
	statusMaxX: 380,

	notesMinX: 380,

	lineTolerance: 1.5,
	descriptionAnchorTolerance: 4,
	boxIdTolerance: 12
};

function isInsideColumn(item: PdfTextItem, minX: number, maxX: number): boolean {
	return item.x >= minX && item.x < maxX;
}

function groupByBaseline(items: PdfTextItem[], tolerance = LAYOUT.lineTolerance): TextLine[] {
	const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);

	const lines: TextLine[] = [];

	for (const item of sorted) {
		let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= tolerance);

		if (!line) {
			line = {
				y: item.y,
				items: []
			};

			lines.push(line);
		}

		line.items.push(item);
	}

	return lines.map((line) => ({
		...line,
		items: line.items.sort((a, b) => a.x - b.x)
	}));
}

function joinTextItems(items: PdfTextItem[]): string {
	const sorted = [...items].sort((a, b) => a.x - b.x);

	let result = '';
	let previous: PdfTextItem | null = null;

	for (const item of sorted) {
		if (!item.str) continue;

		if (previous) {
			const previousRight = previous.x + previous.width;
			const gap = item.x - previousRight;

			if (gap > 1.5 && !result.endsWith(' ')) {
				result += ' ';
			}
		}

		result += item.str;
		previous = item;
	}

	return result.trim();
}

function getColumnText(items: PdfTextItem[], minX: number, maxX: number): string | null {
	const text = joinTextItems(items.filter((item) => isInsideColumn(item, minX, maxX)));

	return text || null;
}

function getRoomName(page: PdfPageData): string | null {
	const headingItems = page.items.filter(
		(item) =>
			item.y >= 600 && item.y <= 660 && item.x >= 50 && item.x < 200 && item.str.trim() !== ''
	);

	const lines = groupByBaseline(headingItems);

	const heading = lines
		.sort((a, b) => b.y - a.y)
		.map((line) => joinTextItems(line.items))
		.find(Boolean);

	return heading || null;
}

/**
 * Identifies inventory entries from lines containing both
 * a quantity and a status.
 *
 * Description text can be positioned slightly above this line.
 */
function getRowAnchors(lines: TextLine[]): RowAnchor[] {
	const anchors: RowAnchor[] = [];

	for (const line of lines) {
		if (line.y >= LAYOUT.headerY - 5 || line.y < LAYOUT.rowMinY) {
			continue;
		}

		const hasQuantity = line.items.some((item) =>
			isInsideColumn(item, LAYOUT.quantityMinX, LAYOUT.quantityMaxX)
		);

		const hasStatus = line.items.some((item) =>
			isInsideColumn(item, LAYOUT.statusMinX, LAYOUT.statusMaxX)
		);

		if (!hasQuantity || !hasStatus) continue;

		const descriptionLines = lines.filter(
			(candidate) =>
				candidate.y >= LAYOUT.rowMinY &&
				candidate.items.some((item) =>
					isInsideColumn(item, LAYOUT.descriptionMinX, LAYOUT.descriptionMaxX)
				)
		);

		const nearestDescription = descriptionLines
			.map((candidate) => ({
				line: candidate,
				distance: Math.abs(candidate.y - line.y)
			}))
			.filter((candidate) => candidate.distance <= LAYOUT.descriptionAnchorTolerance)
			.sort((a, b) => a.distance - b.distance)[0];

		anchors.push({
			y: line.y,
			descriptionY: nearestDescription?.line.y ?? line.y
		});
	}

	return anchors.sort((a, b) => b.y - a.y);
}

function getBoxId(
	pageItems: PdfTextItem[],
	rowY: number
): {
	boxId: string | null;
	rawBoxIdText: string | null;
	ambiguous: boolean;
} {
	const fragments = pageItems
		.filter(
			(item) =>
				isInsideColumn(item, LAYOUT.boxIdMinX, LAYOUT.boxIdMaxX) &&
				Math.abs(item.y - rowY) <= LAYOUT.boxIdTolerance &&
				item.str.trim() !== ''
		)
		.sort((a, b) => b.y - a.y || a.x - b.x);

	if (fragments.length === 0) {
		return {
			boxId: null,
			rawBoxIdText: null,
			ambiguous: false
		};
	}

	const rawBoxIdText = fragments.map((item) => item.str.trim()).join(' ');

	const normalized = fragments.map((item) => item.str.trim()).join('');

	if (/^(?:Smith-\d{6}|\d{8})$/.test(normalized)) {
		return {
			boxId: normalized,
			rawBoxIdText,
			ambiguous: false
		};
	}

	return {
		boxId: null,
		rawBoxIdText,
		ambiguous: true
	};
}

export function extractInventoryTable(page: PdfPageData): ExtractedInventoryRow[] {
	const room = getRoomName(page);
	const lines = groupByBaseline(page.items.filter((item) => item.str.trim() !== ''));

	const anchors = getRowAnchors(lines).filter((anchor) => {
		const descriptionLine = lines.find(
			(line) => Math.abs(line.y - anchor.descriptionY) <= LAYOUT.lineTolerance
		);

		const itemId = getColumnText(
			descriptionLine?.items ?? [],
			LAYOUT.itemIdMinX,
			LAYOUT.itemIdMaxX
		);

		const description = getColumnText(
			descriptionLine?.items ?? [],
			LAYOUT.descriptionMinX,
			LAYOUT.descriptionMaxX
		);

		const isHeader =
			itemId?.trim().toLowerCase() === 'item id' &&
			description?.trim().toLowerCase() === 'description';

		return !isHeader;
	});

	return anchors.map((anchor, index) => {
		const warnings: InventoryExtractionWarning[] = [];

		const nextAnchor = anchors[index + 1];

		// Collect the primary description and any wrapped
		// description lines before the next inventory entry.
		const descriptionLines = lines
			.filter((line) => {
				if (line.y > anchor.descriptionY + 0.5) {
					return false;
				}

				if (nextAnchor && line.y <= nextAnchor.descriptionY + 0.5) {
					return false;
				}

				if (line.y < LAYOUT.rowMinY) {
					return false;
				}

				return line.items.some((item) =>
					isInsideColumn(item, LAYOUT.descriptionMinX, LAYOUT.descriptionMaxX)
				);
			})
			.sort((a, b) => b.y - a.y);

		const description = descriptionLines
			.map((line) => getColumnText(line.items, LAYOUT.descriptionMinX, LAYOUT.descriptionMaxX))
			.filter((text): text is string => text !== null)
			.join(' ');

		// Quantity and status come from the actual anchor line.
		const anchorLine = lines.find((line) => Math.abs(line.y - anchor.y) <= LAYOUT.lineTolerance);

		const anchorItems = anchorLine?.items ?? [];

		const itemId = getColumnText(
			descriptionLines[0]?.items ?? [],
			LAYOUT.itemIdMinX,
			LAYOUT.itemIdMaxX
		);

		const quantity = getColumnText(anchorItems, LAYOUT.quantityMinX, LAYOUT.quantityMaxX);

		const status = getColumnText(anchorItems, LAYOUT.statusMinX, LAYOUT.statusMaxX);

		const notes = getColumnText(
			descriptionLines[0]?.items ?? [],
			LAYOUT.notesMinX,
			Number.POSITIVE_INFINITY
		);

		const box = getBoxId(page.items, anchor.y);

		if (!room) warnings.push('missing-room');
		if (!description) warnings.push('missing-description');
		if (!quantity) warnings.push('missing-quantity');
		if (!status) warnings.push('missing-status');
		if (box.ambiguous) warnings.push('ambiguous-box-id');

		return {
			id: `${page.pageNumber}-${index + 1}`,
			sourcePage: page.pageNumber,
			room,
			itemId,
			boxId: box.boxId,
			rawBoxIdText: box.rawBoxIdText,
			description,
			quantity,
			status,
			notes,
			extractionWarnings: warnings
		};
	});
}
