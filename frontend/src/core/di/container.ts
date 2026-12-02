import {ContagemRepositoryImpl} from '../../data/repositories/ContagemRepositoryImpl';
import {SqliteContagemDataSource} from '../../data/datasources/SqliteContagemDataSource';
import {AppConfigDataSource} from '../../data/datasources/AppConfigDataSource';
import {DjangoSyncDataSource} from '../../data/datasources/DjangoSyncDataSource';
import {ContarObjetos} from '../../domain/usecases/ContarObjetos';
import {ListarContagens} from '../../domain/usecases/ListarContagens';
import {SalvarContagem} from '../../domain/usecases/SalvarContagem';
import {ObjectDetector} from '../../domain/repositories/ObjectDetector';
import {YoloDetector} from '../ai/YoloDetector';
import {EfficientDetDetector} from '../ai/EfficientDetDetector';
import {MODEL_VERSION} from '../ai/modelConfig';
import {persistImage} from '../media/persistImage';
import {gerarId} from '../utils/id';

// 1. DataSources e APIs
const sqliteDs = new SqliteContagemDataSource();
const configDs = new AppConfigDataSource();
const syncApi = new DjangoSyncDataSource(configDs, undefined, true);

// 2. Repositórios e Serviços
const repo = new ContagemRepositoryImpl(sqliteDs, persistImage, syncApi,
  async () => (await configDs.carregarConfig()).escopo ?? 'livre');

// 3. Detector TFLite (IA embarcada)
const detector: ObjectDetector = new YoloDetector();

// 4. Exportação dos Casos de Uso
export const container = {
  configDs,
  syncApi,
  repo,
  contarObjetos: new ContarObjetos(detector, new EfficientDetDetector()),
  salvarContagem: new SalvarContagem(repo, gerarId, MODEL_VERSION),
  listarContagens: new ListarContagens(repo),
};
