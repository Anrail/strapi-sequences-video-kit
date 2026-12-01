import adminAPIRoutes from './admin';
import contentAPIRoutes from './content-api';

const routes: Record<string, unknown> = { admin: adminAPIRoutes, 'content-api': contentAPIRoutes };

export default routes;
