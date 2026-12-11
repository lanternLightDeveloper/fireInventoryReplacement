import type { PdfReader, ExtractedPageImage } from './pdf-reader';

import { extractPhotosFromPage, type ExtractedPhoto } from './photo-page-extractor';

import { extractInventoryTable, type ExtractedInventoryRow } from './inventory-table-extractor';

export type PageScanStatus = 'not-photo-page' | 'photo-page' | 'photo-page-unrecognized';

export interface ScannedPage {
	pageNumber: number;
	status: PageScanStatus;
	photoCount: number;
	imageCount: number;
	inventoryCount: number;
}

export interface ScannedImage extends ExtractedPageImage {
	id: string;
	photoId: string | null;
}

export interface SinglePageScanResult {
	pageNumber: number;
	status: PageScanStatus;
	photos: ExtractedPhoto[];
	images: ScannedImage[];
	inventoryRows: ExtractedInventoryRow[];
}

export interface ScanProgress {
	processedPages: number;
	totalPages: number;
	photoPages: number;
	unrecognizedPhotoPages: number;
	photoCount: number;
	imageCount: number;
	inventoryCount: number;
}

export interface DocumentScanResult {
	totalPages: number;
	photoPages: number;
	unrecognizedPhotoPages: number;
	photoCount: number;
	imageCount: number;
	inventoryCount: number;
	photos: ExtractedPhoto[];
	images: ScannedImage[];
	inventoryRows: ExtractedInventoryRow[];
	pages: ScannedPage[];
}

const BOX_ID_PATTERN = /^Smith-\d+$/;
const IMAGE_CAPTION_TOLERANCE = 12;

function looksLikePhotoPage(items: Awaited<ReturnType<PdfReader['readPage']>>['items']): boolean {
	return items.some(
		(item) =>
			item.x >= 250 &&
			item.x <= 500 &&
			item.y >= 80 &&
			item.y <= 610 &&
			BOX_ID_PATTERN.test(item.str.trim())
	);
}

function linkImagesToPhotos(
	pageHeight: number,
	photos: ExtractedPhoto[],
	images: ExtractedPageImage[]
): ScannedImage[] {
	if (!Number.isFinite(pageHeight) || pageHeight <= 0) {
		throw new Error('Unable to determine the PDF page height.');
	}

	const usedPhotoIds = new Set<string>();

	return images.map((image) => {
		const imageCenterTop = image.pageTop + image.pageHeight / 2;

		let bestPhoto: ExtractedPhoto | null = null;
		let bestDifference = Number.POSITIVE_INFINITY;

		for (const photo of photos) {
			if (usedPhotoIds.has(photo.id)) continue;

			const captionTop = pageHeight - photo.captionY;
			const difference = Math.abs(imageCenterTop - captionTop);

			if (difference <= IMAGE_CAPTION_TOLERANCE && difference < bestDifference) {
				bestPhoto = photo;
				bestDifference = difference;
			}
		}

		if (bestPhoto) {
			usedPhotoIds.add(bestPhoto.id);
		}

		return {
			...image,
			id: `${image.pageNumber}-${image.operatorIndex}`,
			photoId: bestPhoto?.id ?? null
		};
	});
}

export async function scanSinglePage(
	reader: PdfReader,
	pageNumber: number
): Promise<SinglePageScanResult> {
	const log = (message: string, details?: unknown) => {
		console.log(`[PDF Page ${pageNumber}] ${message}`, details ?? '');
	};

	if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > reader.pageCount) {
		throw new Error(`Page number must be between 1 and ${reader.pageCount}.`);
	}

	log('Starting page processing');

	log('Reading page text...');
	const page = await reader.readPage(pageNumber);
	log('Page text read', {
		itemCount: page.items.length,
		textLength: page.text.length,
		height: page.height
	});

	log('Extracting inventory rows...');
	const inventoryRows = extractInventoryTable(page);
	log('Inventory extraction complete', {
		count: inventoryRows.length
	});

	log('Checking whether this is a photo page...');
	const isPhotoPage = looksLikePhotoPage(page.items);
	log('Photo page check complete', { isPhotoPage });

	log('Extracting photo captions...');
	const photos = isPhotoPage ? extractPhotosFromPage(page) : [];
	log('Photo caption extraction complete', {
		count: photos.length
	});

	log('Extracting PDF images...');
	const pageImages = isPhotoPage ? await reader.extractImagesFromPage(pageNumber) : [];
	log('PDF image extraction complete', {
		count: pageImages.length
	});

	log('Linking images to captions...');
	const images = linkImagesToPhotos(page.height, photos, pageImages);
	log('Image linking complete');

	let status: PageScanStatus = 'not-photo-page';

	if (isPhotoPage && photos.length > 0) {
		status = 'photo-page';
	} else if (isPhotoPage) {
		status = 'photo-page-unrecognized';
	}

	log('Page processing complete', {
		status,
		photos: photos.length,
		images: images.length,
		inventoryRows: inventoryRows.length
	});

	return {
		pageNumber,
		status,
		photos,
		images,
		inventoryRows
	};
}

export async function scanDocument(
	reader: PdfReader,
	onProgress?: (progress: ScanProgress) => void
): Promise<DocumentScanResult> {
	const result: DocumentScanResult = {
		totalPages: reader.pageCount,
		photoPages: 0,
		unrecognizedPhotoPages: 0,
		photoCount: 0,
		imageCount: 0,
		inventoryCount: 0,
		photos: [],
		images: [],
		inventoryRows: [],
		pages: []
	};

	for (let pageNumber = 1; pageNumber <= reader.pageCount; pageNumber++) {
		const pageResult = await scanSinglePage(reader, pageNumber);

		if (pageResult.status === 'photo-page') {
			result.photoPages++;
		} else if (pageResult.status === 'photo-page-unrecognized') {
			result.unrecognizedPhotoPages++;
		}

		result.inventoryRows.push(...pageResult.inventoryRows);
		result.inventoryCount += pageResult.inventoryRows.length;

		result.photos.push(...pageResult.photos);
		result.photoCount += pageResult.photos.length;

		result.images.push(...pageResult.images);
		result.imageCount += pageResult.images.length;

		result.pages.push({
			pageNumber,
			status: pageResult.status,
			photoCount: pageResult.photos.length,
			imageCount: pageResult.images.length,
			inventoryCount: pageResult.inventoryRows.length
		});

		onProgress?.({
			processedPages: pageNumber,
			totalPages: reader.pageCount,
			photoPages: result.photoPages,
			unrecognizedPhotoPages: result.unrecognizedPhotoPages,
			photoCount: result.photoCount,
			imageCount: result.imageCount,
			inventoryCount: result.inventoryCount
		});
	}

	return result;
}
