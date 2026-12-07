import type {ContextoTarefa} from '../../domain/entities/Contagem';

export type RootStackParamList = {
  Home: undefined;
  Tarefas: undefined;
  Camera: {tarefa?: ContextoTarefa; initialImageUri?: string; imagemRecebidaEm?: number} | undefined;
  Resultado: {
    imageUri: string;
    imagemRecebidaEm?: number;
    tarefa?: ContextoTarefa;
    cameraPitch?: number | null;
    cameraRoll?: number | null;
    latitude?: number | null;
    longitude?: number | null;
    endereco?: string | null;
    useSahi2x2?: boolean;
  };
  Historico: undefined;
};
