// Контроллер закрытой страницы /ai-total.
// Все эндпоинты защищены authMiddleware (Bearer access-токен).

import aiTotalService from '../services/aiTotalService.js';

const noStore = res => {
	res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
	res.set('Pragma', 'no-cache');
	res.set('Expires', '0');
};

class AiTotalController {
	async getData(req, res, next) {
		try {
			const data = await aiTotalService.getData(req.query || {});
			noStore(res);
			return res.json(data);
		} catch (error) {
			next(error);
		}
	}

	async getDeliveries(req, res, next) {
		try {
			const data = await aiTotalService.getDeliveries(req.query || {});
			noStore(res);
			return res.json(data);
		} catch (error) {
			next(error);
		}
	}

	async getBalance(req, res, next) {
		try {
			const data = await aiTotalService.getBalance(req.query || {});
			noStore(res);
			return res.json(data);
		} catch (error) {
			next(error);
		}
	}
}

export default new AiTotalController();
