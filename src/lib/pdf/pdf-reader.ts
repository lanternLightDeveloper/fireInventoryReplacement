// import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

export interface PdfTextItem {
	str: string;
	x: number;
	y: number;
	width: number;
	height: number;
	fontName: string;
	hasEOL: boolean;
}

export interface PdfPageData {
	pageNumber: number;
	width: number;
	height: number;
	text: string;
	items: PdfTextItem[];
}

export class PdfReader {
	private document: PDFDocumentProxy;
	private loadingTask: PDFDocumentLoadingTask;

	private constructor(document: PDFDocumentProxy, loadingTask: PDFDocumentLoadingTask) {
		this.document = document;
		this.loadingTask = loadingTask;
	}

	static async open(file: File): Promise<PdfReader> {
		if (file.type !== 'application/pdf') {
			throw new Error('The selected file is not a PDF.');
		}

		const pdfjs = await import('pdfjs-dist');
		const workerUrl = (await import('pdfjs-dist/build/pdf.worker.mjs?url')).default;

		pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

		const data = new Uint8Array(await file.arrayBuffer());

		const loadingTask = pdfjs.getDocument({ data });
		const document = await loadingTask.promise;

		return new PdfReader(document, loadingTask);
	}

	get pageCount(): number {
		return this.document.numPages;
	}

	async readPage(pageNumber: number): Promise<PdfPageData> {
		if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > this.pageCount) {
			throw new Error(`Page number must be between 1 and ${this.pageCount}.`);
		}

		const page = await this.document.getPage(pageNumber);
		const viewport = page.getViewport({ scale: 1 });
		const content = await page.getTextContent();

		const items: PdfTextItem[] = content.items
			.filter((item) => 'str' in item)
			.map((item) => {
				if (!('str' in item)) {
					throw new Error('Unexpected PDF text item.');
				}

				return {
					str: item.str,
					x: item.transform[4],
					y: item.transform[5],
					width: item.width,
					height: item.height,
					fontName: item.fontName,
					hasEOL: item.hasEOL
				};
			});

		return {
			pageNumber,
			width: viewport.width,
			height: viewport.height,
			text: items.map((item) => item.str).join(' '),
			items
		};
	}

	async inspectPageImageOperations(pageNumber: number) {
		if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > this.pageCount) {
			throw new Error(`Page number must be between 1 and ${this.pageCount}.`);
		}

		const pdfjs = await import('pdfjs-dist');
		const page = await this.document.getPage(pageNumber);
		const operatorList = await page.getOperatorList();

		const imageOperatorNames = new Set([
			'paintImageXObject',
			'paintInlineImageXObject',
			'paintImageMaskXObject',
			'paintImageMaskXObjectGroup',
			'paintJpegXObject',
			'paintSolidColorImageMask'
		]);

		const operatorNames = new Map<number, string>();

		for (const [name, value] of Object.entries(pdfjs.OPS)) {
			if (typeof value === 'number') {
				operatorNames.set(value, name);
			}
		}

		const results = [];

		for (let index = 0; index < operatorList.fnArray.length; index++) {
			const operatorCode = operatorList.fnArray[index];
			const operatorName = operatorNames.get(operatorCode);

			if (!operatorName || !imageOperatorNames.has(operatorName)) {
				continue;
			}

			const args = operatorList.argsArray[index] ?? [];

			results.push({
				index,
				operator: operatorName,
				arguments: args.map((arg: unknown) => {
					if (typeof arg === 'string' || typeof arg === 'number') {
						return arg;
					}

					if (ArrayBuffer.isView(arg)) {
						return `[typed array: ${arg.constructor.name}]`;
					}

					if (arg && typeof arg === 'object') {
						return `[object: ${arg.constructor.name}]`;
					}

					return typeof arg;
				})
			});
		}

		return results;
	}

	async destroy(): Promise<void> {
		await this.loadingTask.destroy();
	}

	async inspectPageImageObjects(pageNumber: number) {
		if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > this.pageCount) {
			throw new Error(`Page number must be between 1 and ${this.pageCount}.`);
		}

		const page = await this.document.getPage(pageNumber);
		const operatorList = await page.getOperatorList();

		const pdfjs = await import('pdfjs-dist');
		const imageOperatorCode = pdfjs.OPS.paintImageXObject;

		const results = [];

		for (let index = 0; index < operatorList.fnArray.length; index++) {
			if (operatorList.fnArray[index] !== imageOperatorCode) continue;

			const args = operatorList.argsArray[index] ?? [];
			const imageId = args[0];

			console.log(`[PDF Page ${pageNumber}] Image operator`, {
				operatorIndex: index,
				imageId,
				args,
				position: positions.find((entry) => entry.operatorIndex === index)
			});

			if (imageId.startsWith('g_d')) {
				console.warn(`[PDF Page ${pageNumber}] Skipping generated image`, imageId);
				continue;
			}

			if (typeof imageId !== 'string') continue;

			try {
				// const image = page.objs.get(imageId);

				// const properties = Object.entries(image ?? {}).map(([key, value]) => {
				// 	const isTypedArray = ArrayBuffer.isView(value);

				// 	let nestedProperties: string[] = [];

				// 	if (value && typeof value === 'object') {
				// 		nestedProperties = Object.keys(value);
				// 	}

				// 	return {
				// 		key,
				// 		type: value === null ? 'null' : typeof value,
				// 		constructor:
				// 			value && typeof value === 'object' ? (value.constructor?.name ?? 'Object') : null,
				// 		width: value && typeof value === 'object' && 'width' in value ? value.width : null,
				// 		height: value && typeof value === 'object' && 'height' in value ? value.height : null,
				// 		length: isTypedArray ? value.length : null,
				// 		nestedProperties
				// 	};
				// });

				// results.push({
				// 	imageId,
				// 	operatorIndex: index,
				// 	imageKeys: Object.keys(image ?? {}),
				// 	properties
				// });

				const image = page.objs.get(imageId);
				const bitmap = image?.bitmap;

				results.push({
					imageId,
					operatorIndex: index,
					imageWidth: image?.width,
					imageHeight: image?.height,
					dataLength: image?.dataLen,
					bitmapType: bitmap?.constructor?.name ?? typeof bitmap,
					bitmapWidth: bitmap?.width ?? null,
					bitmapHeight: bitmap?.height ?? null,
					bitmapKeys: bitmap ? Object.keys(bitmap).join(', ') : '',
					hasCloseMethod: typeof bitmap?.close === 'function'
				});
			} catch (error) {
				results.push({
					imageId,
					operatorIndex: index,
					error: error instanceof Error ? error.message : String(error)
				});
			}
		}

		return results;
	}

	async inspectPageImagePositions(pageNumber: number) {
		const page = await this.document.getPage(pageNumber);
		const viewport = page.getViewport({ scale: 1 });
		const operatorList = await page.getOperatorList();

		const pdfjs = await import('pdfjs-dist');
		const OPS = pdfjs.OPS;

		// PDF affine transformation matrix:
		// [a, b, c, d, e, f]
		let matrix = [1, 0, 0, 1, 0, 0];
		const matrixStack: number[][] = [];

		function multiplyMatrices(current: number[], next: number[]): number[] {
			const [a, b, c, d, e, f] = current;
			const [na, nb, nc, nd, ne, nf] = next;

			return [
				a * na + c * nb,
				b * na + d * nb,
				a * nc + c * nd,
				b * nc + d * nd,
				a * ne + c * nf + e,
				b * ne + d * nf + f
			];
		}

		function transformPoint(x: number, y: number, m: number[]): { x: number; y: number } {
			return {
				x: m[0] * x + m[2] * y + m[4],
				y: m[1] * x + m[3] * y + m[5]
			};
		}

		const results = [];

		for (let index = 0; index < operatorList.fnArray.length; index++) {
			const operator = operatorList.fnArray[index];
			const args = operatorList.argsArray[index] ?? [];

			if (operator === OPS.save) {
				matrixStack.push([...matrix]);
				continue;
			}

			if (operator === OPS.restore) {
				const previous = matrixStack.pop();

				if (previous) {
					matrix = previous;
				}

				continue;
			}

			if (operator === OPS.transform) {
				const values = args as number[];

				if (values.length === 6) {
					matrix = multiplyMatrices(matrix, values);
				}

				continue;
			}

			if (operator !== OPS.paintImageXObject) continue;

			const imageId = args[0];

			if (typeof imageId !== 'string') continue;

			// The image occupies a unit square in the current
			// PDF transformation matrix.
			const corners = [
				transformPoint(0, 0, matrix),
				transformPoint(1, 0, matrix),
				transformPoint(0, 1, matrix),
				transformPoint(1, 1, matrix)
			];

			const xValues = corners.map((point) => point.x);
			const yValues = corners.map((point) => point.y);

			const left = Math.min(...xValues);
			const right = Math.max(...xValues);
			const bottom = Math.min(...yValues);
			const top = Math.max(...yValues);

			results.push({
				imageId,
				operatorIndex: index,
				imageWidth: null,
				imageHeight: null,

				// Coordinates measured from the PDF's bottom-left.
				pdfLeft: left,
				pdfBottom: bottom,
				pdfWidth: right - left,
				pdfHeight: top - bottom,

				// Coordinates measured from the page's top-left.
				pageLeft: left,
				pageTop: viewport.height - top,
				pageWidth: right - left,
				pageHeight: top - bottom,

				matrix: [...matrix]
			});
		}

		return results;
	}

	async extractImagesFromPage(pageNumber: number): Promise<ExtractedPageImage[]> {
		const page = await this.document.getPage(pageNumber);
		const operatorList = await page.getOperatorList();

		// Get the image positions using the graphics transformations.
		const positions = await this.inspectPageImagePositions(pageNumber);

		const pdfjs = await import('pdfjs-dist');
		const imageOperatorCode = pdfjs.OPS.paintImageXObject;

		const images: ExtractedPageImage[] = [];

		for (let index = 0; index < operatorList.fnArray.length; index++) {
			if (operatorList.fnArray[index] !== imageOperatorCode) continue;

			const args = operatorList.argsArray[index] ?? [];
			const imageId = args[0];

			if (typeof imageId !== 'string') continue;

			// PDF.js may still be loading this image. Register a callback
			// and wait until the object is actually available.
			console.log(`[PDF Page ${pageNumber}] Waiting for image object`, imageId);
			const imageObjects = imageId.startsWith('g_') ? page.commonObjs : page.objs;

			const image = await new Promise((resolve) => {
				imageObjects.get(imageId, resolve);
			});

			// const image = await new Promise<{
			// 	bitmap?: CanvasImageSource & {
			// 		displayWidth?: number;
			// 		displayHeight?: number;
			// 	};
			// 	width: number;
			// 	height: number;
			// }>((resolve, reject) => {
			// 	try {
			// 		const existingImage = page.objs.get(imageId, resolve);

			// 		if (existingImage) {
			// 			resolve(existingImage);
			// 		}
			// 	} catch (error) {
			// 		reject(error);
			// 	}
			// });

			console.log(`[PDF Page ${pageNumber}] Image object received`, imageId);

			const bitmap = image.bitmap;

			if (!bitmap) {
				throw new Error(`Image ${imageId} has no bitmap on page ${pageNumber}.`);
			}

			const position = positions.find((entry) => entry.operatorIndex === index);

			if (!position) {
				throw new Error(`Position for image ${imageId} was not found.`);
			}

			const width = bitmap.displayWidth || image.width;
			const height = bitmap.displayHeight || image.height;

			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;

			const context = canvas.getContext('2d');

			if (!context) {
				throw new Error('Could not create an image canvas.');
			}

			context.drawImage(bitmap, 0, 0);

			const blob = await new Promise<Blob>((resolve, reject) => {
				canvas.toBlob((result) => {
					if (result) {
						resolve(result);
					} else {
						reject(new Error(`Could not convert image ${imageId} to PNG.`));
					}
				}, 'image/png');
			});

			images.push({
				pageNumber,
				imageId,
				operatorIndex: index,
				width,
				height,
				pageLeft: position.pageLeft,
				pageTop: position.pageTop,
				pageWidth: position.pageWidth,
				pageHeight: position.pageHeight,
				blob
			});
		}

		return images;
	}
}

export interface ExtractedPageImage {
	pageNumber: number;
	imageId: string;
	operatorIndex: number;

	// Original image pixel dimensions.
	width: number;
	height: number;

	// Position and dimensions on the PDF page.
	pageLeft: number;
	pageTop: number;
	pageWidth: number;
	pageHeight: number;

	blob: Blob;
}
