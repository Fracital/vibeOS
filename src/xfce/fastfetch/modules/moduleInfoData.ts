// fastfetch 2.71.0 src/modules/*/*.c: the static fields of each FFModuleBaseInfo
// (name, description, displayName, formatArgs, defaultOrder) and the C
// functions it points at. Generated data; display names are UTF-16 here and
// become UTF-8 bytes in ffModuleDisplayName.
export interface FFModuleMeta { name: string; description: string; displayName: { en: string } & Record<string, string>; formatArgs: readonly { desc: string; name: string }[]; defaultOrder: number; dir: string; fns: Record<string, string | null>; icon: string | null }
export const ffModuleMeta: Record<string, FFModuleMeta> = {
	"Battery": {
		"name": "Battery",
		"description": "Print battery information",
		"displayName": {
			"en": "Battery",
			"ar": "البطارية",
			"cs": "Baterie",
			"de": "Akku",
			"es": "Batería",
			"fi": "Akku",
			"fr": "Batterie",
			"gl": "Batería",
			"he": "סוללה",
			"id": "Baterai",
			"it": "Batteria",
			"ja": "バッテリー",
			"ko": "배터리",
			"pl": "Bateria",
			"pt": "Bateria",
			"ru": "Батарея",
			"tr": "Pil",
			"uk": "Батарея",
			"vi": "Pin",
			"zh_CN": "电池",
			"zh_TW": "電池"
		},
		"formatArgs": [
			{
				"desc": "Battery manufacturer",
				"name": "manufacturer"
			},
			{
				"desc": "Battery model name *",
				"name": "model-name"
			},
			{
				"desc": "Battery technology",
				"name": "technology"
			},
			{
				"desc": "Battery capacity (percentage num)",
				"name": "capacity"
			},
			{
				"desc": "Battery status",
				"name": "status"
			},
			{
				"desc": "Battery temperature (formatted)",
				"name": "temperature"
			},
			{
				"desc": "Battery cycle count",
				"name": "cycle-count"
			},
			{
				"desc": "Battery serial number",
				"name": "serial"
			},
			{
				"desc": "Battery manufacture date",
				"name": "manufacture-date"
			},
			{
				"desc": "Battery capacity (percentage bar)",
				"name": "capacity-bar"
			},
			{
				"desc": "Battery time remaining days",
				"name": "time-days"
			},
			{
				"desc": "Battery time remaining hours",
				"name": "time-hours"
			},
			{
				"desc": "Battery time remaining minutes",
				"name": "time-minutes"
			},
			{
				"desc": "Battery time remaining seconds",
				"name": "time-seconds"
			},
			{
				"desc": "Battery time remaining (formatted)",
				"name": "time-formatted"
			}
		],
		"defaultOrder": 45,
		"fns": {
			"initOptions": "ffInitBatteryOptions",
			"destroyOptions": "ffDestroyBatteryOptions",
			"parseJsonObject": "ffParseBatteryJsonObject",
			"printModule": "ffPrintBattery",
			"generateJsonResult": "ffGenerateBatteryJsonResult",
			"generateJsonConfig": "ffGenerateBatteryJsonConfig"
		},
		"dir": "battery",
		"icon": ""
	},
	"Bios": {
		"name": "BIOS",
		"description": "Print first-stage bootloader information (name, version, release date, etc.)",
		"displayName": {
			"en": "BIOS",
			"ar": "BIOS",
			"cs": "BIOS",
			"de": "BIOS",
			"es": "BIOS",
			"fi": "BIOS",
			"fr": "BIOS",
			"gl": "BIOS",
			"he": "BIOS",
			"id": "BIOS",
			"it": "BIOS",
			"ja": "BIOS",
			"ko": "BIOS",
			"pl": "BIOS",
			"pt": "BIOS",
			"ru": "BIOS",
			"tr": "BIOS",
			"uk": "BIOS",
			"vi": "BIOS",
			"zh_CN": "BIOS",
			"zh_TW": "BIOS"
		},
		"formatArgs": [
			{
				"desc": "BIOS date",
				"name": "date"
			},
			{
				"desc": "BIOS release",
				"name": "release"
			},
			{
				"desc": "BIOS vendor",
				"name": "vendor"
			},
			{
				"desc": "BIOS version",
				"name": "version"
			},
			{
				"desc": "Firmware type *",
				"name": "type"
			}
		],
		"defaultOrder": 5,
		"fns": {
			"initOptions": "ffInitBiosOptions",
			"destroyOptions": "ffDestroyBiosOptions",
			"parseJsonObject": "ffParseBiosJsonObject",
			"printModule": "ffPrintBios",
			"generateJsonResult": "ffGenerateBiosJsonResult",
			"generateJsonConfig": "ffGenerateBiosJsonConfig"
		},
		"dir": "bios",
		"icon": ""
	},
	"Bluetooth": {
		"name": "Bluetooth",
		"description": "List connected Bluetooth devices",
		"displayName": {
			"en": "Bluetooth",
			"ar": "بلوتوث",
			"cs": "Bluetooth",
			"de": "Bluetooth",
			"es": "Bluetooth",
			"fi": "Bluetooth",
			"fr": "Bluetooth",
			"gl": "Bluetooth",
			"he": "בלוטות'",
			"id": "Bluetooth",
			"it": "Bluetooth",
			"ja": "ブルートゥース",
			"ko": "블루투스",
			"pl": "Bluetooth",
			"pt": "Bluetooth",
			"ru": "Bluetooth",
			"tr": "Bluetooth",
			"uk": "Bluetooth",
			"vi": "Bluetooth",
			"zh_CN": "蓝牙设备",
			"zh_TW": "藍牙裝置"
		},
		"formatArgs": [
			{
				"desc": "Name",
				"name": "name"
			},
			{
				"desc": "Address",
				"name": "address"
			},
			{
				"desc": "Type",
				"name": "type"
			},
			{
				"desc": "Bluetooth stacks the device answers on",
				"name": "device-type"
			},
			{
				"desc": "Battery percentage number",
				"name": "battery-percentage"
			},
			{
				"desc": "Battery percentage bar",
				"name": "battery-percentage-bar"
			},
			{
				"desc": "Signal quality number",
				"name": "signal-quality"
			},
			{
				"desc": "Signal quality bar",
				"name": "signal-quality-bar"
			},
			{
				"desc": "Is connected",
				"name": "connected"
			}
		],
		"defaultOrder": 59,
		"fns": {
			"initOptions": "ffInitBluetoothOptions",
			"destroyOptions": "ffDestroyBluetoothOptions",
			"parseJsonObject": "ffParseBluetoothJsonObject",
			"printModule": "ffPrintBluetooth",
			"generateJsonResult": "ffGenerateBluetoothJsonResult",
			"generateJsonConfig": "ffGenerateBluetoothJsonConfig"
		},
		"dir": "bluetooth",
		"icon": ""
	},
	"BluetoothRadio": {
		"name": "BluetoothRadio",
		"description": "List Bluetooth radios (supported versions, vendors, etc.)",
		"displayName": {
			"en": "Bluetooth Radio",
			"ar": "راديو بلوتوث",
			"cs": "Bluetooth rádio",
			"de": "Bluetooth-Adapter",
			"es": "Adaptador Bluetooth",
			"fi": "Bluetooth-adapteri",
			"fr": "Adaptateur Bluetooth",
			"gl": "Adaptador Bluetooth",
			"he": "רדיו בלוטות'",
			"id": "Radio Bluetooth",
			"it": "Adattatore Bluetooth",
			"ja": "ブルートゥースアダプター",
			"ko": "블루투스 어댑터",
			"pl": "Adapter Bluetooth",
			"pt": "Adaptador Bluetooth",
			"ru": "Bluetooth-адаптер",
			"tr": "Bluetooth Adaptörü",
			"uk": "Радіомодуль Bluetooth",
			"vi": "Radio Bluetooth",
			"zh_CN": "蓝牙适配器",
			"zh_TW": "藍牙配接器"
		},
		"formatArgs": [
			{
				"desc": "Radio name for discovering *",
				"name": "name"
			},
			{
				"desc": "Address",
				"name": "address"
			},
			{
				"desc": "LMP version",
				"name": "lmp-version"
			},
			{
				"desc": "LMP subversion",
				"name": "lmp-subversion"
			},
			{
				"desc": "Bluetooth version",
				"name": "version"
			},
			{
				"desc": "Vendor",
				"name": "vendor"
			},
			{
				"desc": "Discoverable",
				"name": "discoverable"
			},
			{
				"desc": "Connectable / Pairable",
				"name": "connectable"
			}
		],
		"defaultOrder": 60,
		"fns": {
			"initOptions": "ffInitBluetoothRadioOptions",
			"destroyOptions": "ffDestroyBluetoothRadioOptions",
			"parseJsonObject": "ffParseBluetoothRadioJsonObject",
			"printModule": "ffPrintBluetoothRadio",
			"generateJsonResult": "ffGenerateBluetoothRadioJsonResult",
			"generateJsonConfig": "ffGenerateBluetoothRadioJsonConfig"
		},
		"dir": "bluetoothradio",
		"icon": "󰐻"
	},
	"Board": {
		"name": "Board",
		"description": "Print motherboard name and other information",
		"displayName": {
			"en": "Board",
			"ar": "اللوحة الأم",
			"cs": "Základní deska",
			"de": "Mainboard",
			"es": "Placa base",
			"fi": "Emolevy",
			"fr": "Carte mère",
			"gl": "Placa base",
			"he": "לוח אם",
			"id": "Papan Induk",
			"it": "Scheda madre",
			"ja": "マザーボード",
			"ko": "메인보드",
			"pl": "Płyta główna",
			"pt": "Placa-mãe",
			"ru": "Материнская плата",
			"tr": "Anakart",
			"uk": "Материнська плата",
			"vi": "Bo mạch chủ",
			"zh_CN": "主板",
			"zh_TW": "主機板"
		},
		"formatArgs": [
			{
				"desc": "Board name",
				"name": "name"
			},
			{
				"desc": "Board vendor",
				"name": "vendor"
			},
			{
				"desc": "Board version",
				"name": "version"
			},
			{
				"desc": "Board serial number",
				"name": "serial"
			}
		],
		"defaultOrder": 7,
		"fns": {
			"initOptions": "ffInitBoardOptions",
			"destroyOptions": "ffDestroyBoardOptions",
			"parseJsonObject": "ffParseBoardJsonObject",
			"printModule": "ffPrintBoard",
			"generateJsonResult": "ffGenerateBoardJsonResult",
			"generateJsonConfig": "ffGenerateBoardJsonConfig"
		},
		"dir": "board",
		"icon": ""
	},
	"Bootmgr": {
		"name": "Bootmgr",
		"description": "Print second-stage bootloader information (name, firmware, etc.)",
		"displayName": {
			"en": "Boot Manager",
			"ar": "مدير الإقلاع",
			"cs": "Správce spouštění",
			"de": "Boot-Manager",
			"es": "Gestor de arranque",
			"fi": "Käynnistyslataaja",
			"fr": "Gestionnaire de démarrage",
			"gl": "Xestor de arranque",
			"he": "מנהל אתחול",
			"id": "Manajer Boot",
			"it": "Gestore di avvio",
			"ja": "ブートマネージャー",
			"ko": "부트 매니저",
			"pl": "Menedżer rozruchu",
			"pt": "Gerenciador de inicialização",
			"ru": "Менеджер загрузки",
			"tr": "Önyükleme Yöneticisi",
			"uk": "Менеджер завантаження",
			"vi": "Trình quản lý khởi động",
			"zh_CN": "启动管理器",
			"zh_TW": "啟動管理器"
		},
		"formatArgs": [
			{
				"desc": "Name / description",
				"name": "name"
			},
			{
				"desc": "Firmware file path",
				"name": "firmware-path"
			},
			{
				"desc": "Firmware file name",
				"name": "firmware-name"
			},
			{
				"desc": "Is secure boot enabled",
				"name": "secure-boot"
			},
			{
				"desc": "Boot order",
				"name": "order"
			}
		],
		"defaultOrder": 6,
		"fns": {
			"initOptions": "ffInitBootmgrOptions",
			"destroyOptions": "ffDestroyBootmgrOptions",
			"parseJsonObject": "ffParseBootmgrJsonObject",
			"printModule": "ffPrintBootmgr",
			"generateJsonResult": "ffGenerateBootmgrJsonResult",
			"generateJsonConfig": "ffGenerateBootmgrJsonConfig"
		},
		"dir": "bootmgr",
		"icon": ""
	},
	"Break": {
		"name": "Break",
		"description": "Print an empty line",
		"displayName": {
			"en": "Break",
			"ar": "فاصل",
			"cs": "Konec řádku",
			"de": "Umbruch",
			"es": "Salto de línea",
			"fi": "Rivinvaihto",
			"fr": "Saut de ligne",
			"gl": "Salto de liña",
			"he": "מעבר שורה",
			"id": "Baris Baru",
			"it": "Interruzione",
			"ja": "改行",
			"ko": "줄 바꿈",
			"pl": "Przerwa",
			"pt": "Quebra",
			"ru": "Разрыв",
			"tr": "Satır Sonu",
			"uk": "Розрив рядка",
			"vi": "Xuống dòng",
			"zh_CN": "换行",
			"zh_TW": "換行"
		},
		"formatArgs": [],
		"defaultOrder": 72,
		"fns": {
			"initOptions": "ffInitBreakOptions",
			"destroyOptions": "ffDestroyBreakOptions",
			"parseJsonObject": "ffParseBreakJsonObject",
			"printModule": "ffPrintBreak",
			"generateJsonResult": null,
			"generateJsonConfig": null
		},
		"dir": "break",
		"icon": null
	},
	"Brightness": {
		"name": "Brightness",
		"description": "Print the current brightness level of your monitors",
		"displayName": {
			"en": "Brightness",
			"ar": "السطوع",
			"cs": "Jas",
			"de": "Helligkeit",
			"es": "Brillo",
			"fi": "Kirkkaus",
			"fr": "Luminosité",
			"gl": "Brillo",
			"he": "בהירות",
			"id": "Kecerahan",
			"it": "Luminosità",
			"ja": "明るさ",
			"ko": "밝기",
			"pl": "Jasność",
			"pt": "Brilho",
			"ru": "Яркость",
			"tr": "Parlaklık",
			"uk": "Яскравість",
			"vi": "Độ sáng",
			"zh_CN": "亮度",
			"zh_TW": "亮度"
		},
		"formatArgs": [
			{
				"desc": "Screen brightness (percentage num)",
				"name": "percentage"
			},
			{
				"desc": "Screen name *",
				"name": "name"
			},
			{
				"desc": "Maximum brightness value",
				"name": "max"
			},
			{
				"desc": "Minimum brightness value",
				"name": "min"
			},
			{
				"desc": "Current brightness value",
				"name": "current"
			},
			{
				"desc": "Screen brightness (percentage bar)",
				"name": "percentage-bar"
			},
			{
				"desc": "Is built-in screen",
				"name": "is-builtin"
			}
		],
		"defaultOrder": 18,
		"fns": {
			"initOptions": "ffInitBrightnessOptions",
			"destroyOptions": "ffDestroyBrightnessOptions",
			"parseJsonObject": "ffParseBrightnessJsonObject",
			"printModule": "ffPrintBrightness",
			"generateJsonResult": "ffGenerateBrightnessJsonResult",
			"generateJsonConfig": "ffGenerateBrightnessJsonConfig"
		},
		"dir": "brightness",
		"icon": "󰯪"
	},
	"Btrfs": {
		"name": "Btrfs",
		"description": "Print Linux BTRFS volumes",
		"displayName": {
			"en": "BTRFS",
			"ar": "BTRFS",
			"cs": "BTRFS",
			"de": "BTRFS",
			"es": "BTRFS",
			"fi": "BTRFS",
			"fr": "BTRFS",
			"gl": "BTRFS",
			"he": "BTRFS",
			"id": "BTRFS",
			"it": "BTRFS",
			"ja": "BTRFS",
			"ko": "BTRFS",
			"pl": "BTRFS",
			"pt": "BTRFS",
			"ru": "BTRFS",
			"tr": "BTRFS",
			"uk": "BTRFS",
			"vi": "BTRFS",
			"zh_CN": "BTRFS",
			"zh_TW": "BTRFS"
		},
		"formatArgs": [
			{
				"desc": "Name / Label *",
				"name": "name"
			},
			{
				"desc": "UUID",
				"name": "uuid"
			},
			{
				"desc": "Associated devices",
				"name": "devices"
			},
			{
				"desc": "Enabled features",
				"name": "features"
			},
			{
				"desc": "Size used",
				"name": "used"
			},
			{
				"desc": "Size allocated",
				"name": "allocated"
			},
			{
				"desc": "Size total",
				"name": "total"
			},
			{
				"desc": "Used percentage num",
				"name": "used-percentage"
			},
			{
				"desc": "Allocated percentage num",
				"name": "allocated-percentage"
			},
			{
				"desc": "Used percentage bar",
				"name": "used-percentage-bar"
			},
			{
				"desc": "Allocated percentage bar",
				"name": "allocated-percentage-bar"
			},
			{
				"desc": "Node size",
				"name": "node-size"
			},
			{
				"desc": "Sector size",
				"name": "sector-size"
			}
		],
		"defaultOrder": 43,
		"fns": {
			"initOptions": "ffInitBtrfsOptions",
			"destroyOptions": "ffDestroyBtrfsOptions",
			"parseJsonObject": "ffParseBtrfsJsonObject",
			"printModule": "ffPrintBtrfs",
			"generateJsonResult": "ffGenerateBtrfsJsonResult",
			"generateJsonConfig": "ffGenerateBtrfsJsonConfig"
		},
		"dir": "btrfs",
		"icon": "󱑛"
	},
	"Camera": {
		"name": "Camera",
		"description": "Print available cameras",
		"displayName": {
			"en": "Camera",
			"ar": "الكاميرا",
			"cs": "Kamera",
			"de": "Kamera",
			"es": "Cámara",
			"fi": "Kamera",
			"fr": "Caméra",
			"gl": "Cámara",
			"he": "מצלמה",
			"id": "Kamera",
			"it": "Fotocamera",
			"ja": "カメラ",
			"ko": "카메라",
			"pl": "Kamera",
			"pt": "Câmera",
			"ru": "Камера",
			"tr": "Kamera",
			"uk": "Камера",
			"vi": "Máy ảnh",
			"zh_CN": "摄像头",
			"zh_TW": "攝像頭"
		},
		"formatArgs": [
			{
				"desc": "Device name",
				"name": "name"
			},
			{
				"desc": "Vendor",
				"name": "vendor"
			},
			{
				"desc": "Color space",
				"name": "colorspace"
			},
			{
				"desc": "Identifier",
				"name": "id"
			},
			{
				"desc": "Width (in px)",
				"name": "width"
			},
			{
				"desc": "Height (in px)",
				"name": "height"
			}
		],
		"defaultOrder": 62,
		"fns": {
			"initOptions": "ffInitCameraOptions",
			"destroyOptions": "ffDestroyCameraOptions",
			"parseJsonObject": "ffParseCameraJsonObject",
			"printModule": "ffPrintCamera",
			"generateJsonResult": "ffGenerateCameraJsonResult",
			"generateJsonConfig": "ffGenerateCameraJsonConfig"
		},
		"dir": "camera",
		"icon": "󰄀"
	},
	"Chassis": {
		"name": "Chassis",
		"description": "Print chassis type information (desktop, laptop, etc.)",
		"displayName": {
			"en": "Chassis",
			"ar": "الهيكل",
			"cs": "Skříň",
			"de": "Gehäuse",
			"es": "Chasis",
			"fi": "Alusta",
			"fr": "Châssis",
			"gl": "Chasis",
			"he": "מארז",
			"id": "Casing",
			"it": "Telaio",
			"ja": "シャーシ",
			"ko": "섀시",
			"pl": "Obudowa",
			"pt": "Chassi",
			"ru": "Корпус",
			"tr": "Kasa",
			"uk": "Корпус",
			"vi": "Vỏ máy",
			"zh_CN": "机箱",
			"zh_TW": "機箱"
		},
		"formatArgs": [
			{
				"desc": "Chassis type",
				"name": "type"
			},
			{
				"desc": "Chassis vendor",
				"name": "vendor"
			},
			{
				"desc": "Chassis version",
				"name": "version"
			},
			{
				"desc": "Chassis serial number",
				"name": "serial"
			}
		],
		"defaultOrder": 8,
		"fns": {
			"initOptions": "ffInitChassisOptions",
			"destroyOptions": "ffDestroyChassisOptions",
			"parseJsonObject": "ffParseChassisJsonObject",
			"printModule": "ffPrintChassis",
			"generateJsonResult": "ffGenerateChassisJsonResult",
			"generateJsonConfig": "ffGenerateChassisJsonConfig"
		},
		"dir": "chassis",
		"icon": ""
	},
	"Codec": {
		"name": "Codec",
		"description": "Print hardware video acceleration codec types (decode / encode)",
		"displayName": {
			"en": "Codec",
			"ar": "الترميز",
			"cs": "Kodek",
			"de": "Codec",
			"es": "Códec",
			"fi": "Koodekki",
			"fr": "Codec",
			"gl": "Códec",
			"he": "קודק",
			"id": "Kodek",
			"it": "Codec",
			"ja": "コーデック",
			"ko": "코덱",
			"pl": "Kodek",
			"pt": "Codec",
			"ru": "Кодек",
			"tr": "Kodek",
			"uk": "Кодек",
			"vi": "Codec",
			"zh_CN": "编解码器",
			"zh_TW": "編解碼器"
		},
		"formatArgs": [
			{
				"desc": "GPU name *",
				"name": "gpu"
			},
			{
				"desc": "Decoder / Encoder *",
				"name": "direction"
			},
			{
				"desc": "Compatibility alias of codec types",
				"name": "types"
			},
			{
				"desc": "Platform API used for detection",
				"name": "platform-api"
			}
		],
		"defaultOrder": 38,
		"fns": {
			"initOptions": "ffInitCodecOptions",
			"destroyOptions": "ffDestroyCodecOptions",
			"parseJsonObject": "ffParseCodecJsonObject",
			"printModule": "ffPrintCodec",
			"generateJsonResult": "ffGenerateCodecJsonResult",
			"generateJsonConfig": "ffGenerateCodecJsonConfig"
		},
		"dir": "codec",
		"icon": "󰈫"
	},
	"Colors": {
		"name": "Colors",
		"description": "Display the terminal's 16-color palette",
		"displayName": {
			"en": "Colors",
			"ar": "الألوان",
			"cs": "Barvy",
			"de": "Farben",
			"es": "Colores",
			"fi": "Värit",
			"fr": "Couleurs",
			"gl": "Cores",
			"he": "צבעים",
			"id": "Warna",
			"it": "Colori",
			"ja": "色",
			"ko": "색상",
			"pl": "Kolory",
			"pt": "Cores",
			"ru": "Цвета",
			"tr": "Renkler",
			"uk": "Кольори",
			"vi": "Màu sắc",
			"zh_CN": "颜色",
			"zh_TW": "顏色"
		},
		"formatArgs": [],
		"defaultOrder": 73,
		"fns": {
			"initOptions": "ffInitColorsOptions",
			"destroyOptions": "ffDestroyColorsOptions",
			"parseJsonObject": "ffParseColorsJsonObject",
			"printModule": "ffPrintColors",
			"generateJsonResult": null,
			"generateJsonConfig": "ffGenerateColorsJsonConfig"
		},
		"dir": "colors",
		"icon": ""
	},
	"Command": {
		"name": "Command",
		"description": "Run custom shell scripts",
		"displayName": {
			"en": "Command",
			"ar": "الأمر",
			"cs": "Příkaz",
			"de": "Befehl",
			"es": "Comando",
			"fi": "Komento",
			"fr": "Commande",
			"gl": "Comando",
			"he": "פקודה",
			"id": "Perintah",
			"it": "Comando",
			"ja": "コマンド",
			"ko": "명령어",
			"pl": "Polecenie",
			"pt": "Comando",
			"ru": "Команда",
			"tr": "Komut",
			"uk": "Команда",
			"vi": "Lệnh",
			"zh_CN": "命令",
			"zh_TW": "命令"
		},
		"formatArgs": [
			{
				"desc": "Command result",
				"name": "result"
			}
		],
		"defaultOrder": 0,
		"fns": {
			"initOptions": "ffInitCommandOptions",
			"destroyOptions": "ffDestroyCommandOptions",
			"parseJsonObject": "ffParseCommandJsonObject",
			"printModule": "ffPrintCommand",
			"generateJsonResult": "ffGenerateCommandJsonResult",
			"generateJsonConfig": "ffGenerateCommandJsonConfig"
		},
		"dir": "command",
		"icon": ""
	},
	"CPU": {
		"name": "CPU",
		"description": "Print CPU name, frequency, etc.",
		"displayName": {
			"en": "CPU",
			"ar": "المعالج",
			"cs": "CPU",
			"de": "CPU",
			"es": "CPU",
			"fi": "Suoritin",
			"fr": "CPU",
			"gl": "CPU",
			"he": "מעבד",
			"id": "CPU",
			"it": "CPU",
			"ja": "CPU",
			"ko": "CPU",
			"pl": "CPU",
			"pt": "CPU",
			"ru": "Процессор",
			"tr": "CPU",
			"uk": "CPU",
			"vi": "CPU",
			"zh_CN": "CPU",
			"zh_TW": "CPU"
		},
		"formatArgs": [
			{
				"desc": "Name",
				"name": "name"
			},
			{
				"desc": "Vendor",
				"name": "vendor"
			},
			{
				"desc": "Physical core count",
				"name": "cores-physical"
			},
			{
				"desc": "Logical core count",
				"name": "cores-logical"
			},
			{
				"desc": "Online core count",
				"name": "cores-online"
			},
			{
				"desc": "Base frequency (formatted)",
				"name": "freq-base"
			},
			{
				"desc": "Max frequency (formatted)",
				"name": "freq-max"
			},
			{
				"desc": "Temperature (formatted)",
				"name": "temperature"
			},
			{
				"desc": "Logical core count grouped by frequency",
				"name": "core-types"
			},
			{
				"desc": "Processor package count",
				"name": "packages"
			},
			{
				"desc": "CPU microarchitecture",
				"name": "march"
			},
			{
				"desc": "NUMA node count",
				"name": "numa-nodes"
			}
		],
		"defaultOrder": 33,
		"fns": {
			"initOptions": "ffInitCPUOptions",
			"destroyOptions": "ffDestroyCPUOptions",
			"parseJsonObject": "ffParseCPUJsonObject",
			"printModule": "ffPrintCPU",
			"generateJsonResult": "ffGenerateCPUJsonResult",
			"generateJsonConfig": "ffGenerateCPUJsonConfig"
		},
		"dir": "cpu",
		"icon": ""
	},
	"CPUCache": {
		"name": "CPUCache",
		"description": "Print CPU cache sizes",
		"displayName": {
			"en": "CPU Cache",
			"ar": "ذاكرة المعالج المؤقتة",
			"cs": "Mezipaměť CPU",
			"de": "CPU-Cache",
			"es": "Caché de la CPU",
			"fi": "Suorittimen Välimuisti",
			"fr": "Cache CPU",
			"gl": "Caché da CPU",
			"he": "מטמון מעבד",
			"id": "Cache CPU",
			"it": "Cache CPU",
			"ja": "CPUキャッシュ",
			"ko": "CPU 캐시",
			"pl": "Pamięć podręczna CPU",
			"pt": "Cache da CPU",
			"ru": "Кэш процессора",
			"tr": "CPU Önbelleği",
			"uk": "Кеш ЦП",
			"vi": "Bộ nhớ đệm CPU",
			"zh_CN": "CPU缓存",
			"zh_TW": "CPU快取記憶體"
		},
		"formatArgs": [
			{
				"desc": "Separate result",
				"name": "result"
			},
			{
				"desc": "Sum result",
				"name": "sum"
			},
			{
				"desc": "Cache level *",
				"name": "level"
			}
		],
		"defaultOrder": 34,
		"fns": {
			"initOptions": "ffInitCPUCacheOptions",
			"destroyOptions": "ffDestroyCPUCacheOptions",
			"parseJsonObject": "ffParseCPUCacheJsonObject",
			"printModule": "ffPrintCPUCache",
			"generateJsonResult": "ffGenerateCPUCacheJsonResult",
			"generateJsonConfig": "ffGenerateCPUCacheJsonConfig"
		},
		"dir": "cpucache",
		"icon": ""
	},
	"CPUUsage": {
		"name": "CPUUsage",
		"description": "Print CPU usage. Collecting data takes some time",
		"displayName": {
			"en": "CPU Usage",
			"ar": "استخدام المعالج",
			"cs": "Využití CPU",
			"de": "CPU-Auslastung",
			"es": "Uso de la CPU",
			"fi": "Suorittimen Käyttö",
			"fr": "Utilisation du CPU",
			"gl": "Uso da CPU",
			"he": "שימוש במעבד",
			"id": "Penggunaan CPU",
			"it": "Utilizzo della CPU",
			"ja": "CPU使用率",
			"ko": "CPU 사용량",
			"pl": "Użycie CPU",
			"pt": "Uso da CPU",
			"ru": "Использование процессора",
			"tr": "CPU Kullanımı",
			"uk": "Використання ЦП",
			"vi": "Mức sử dụng CPU",
			"zh_CN": "CPU使用率",
			"zh_TW": "CPU使用率"
		},
		"formatArgs": [
			{
				"desc": "CPU usage (percentage num, average)",
				"name": "avg"
			},
			{
				"desc": "CPU usage (percentage num, maximum)",
				"name": "max"
			},
			{
				"desc": "CPU core index of maximum usage",
				"name": "max-index"
			},
			{
				"desc": "CPU usage (percentage num, minimum)",
				"name": "min"
			},
			{
				"desc": "CPU core index of minimum usage",
				"name": "min-index"
			},
			{
				"desc": "CPU usage (percentage bar, average)",
				"name": "avg-bar"
			},
			{
				"desc": "CPU usage (percentage bar, maximum)",
				"name": "max-bar"
			},
			{
				"desc": "CPU usage (percentage bar, minimum)",
				"name": "min-bar"
			}
		],
		"defaultOrder": 35,
		"fns": {
			"initOptions": "ffInitCPUUsageOptions",
			"destroyOptions": "ffDestroyCPUUsageOptions",
			"parseJsonObject": "ffParseCPUUsageJsonObject",
			"printModule": "ffPrintCPUUsage",
			"generateJsonResult": "ffGenerateCPUUsageJsonResult",
			"generateJsonConfig": "ffGenerateCPUUsageJsonConfig"
		},
		"dir": "cpuusage",
		"icon": "󰓅"
	},
	"Cursor": {
		"name": "Cursor",
		"description": "Print cursor style name",
		"displayName": {
			"en": "Cursor",
			"ar": "المؤشر",
			"cs": "Kurzor",
			"de": "Mauszeiger",
			"es": "Cursor",
			"fi": "Kursori",
			"fr": "Curseur",
			"gl": "Cursor",
			"he": "סמן",
			"id": "Kursor",
			"it": "Cursore",
			"ja": "カーソル",
			"ko": "커서",
			"pl": "Kursor",
			"pt": "Cursor",
			"ru": "Курсор",
			"tr": "İmleç",
			"uk": "Курсор",
			"vi": "Con trỏ",
			"zh_CN": "光标",
			"zh_TW": "游標"
		},
		"formatArgs": [
			{
				"desc": "Cursor theme",
				"name": "theme"
			},
			{
				"desc": "Cursor size",
				"name": "size"
			}
		],
		"defaultOrder": 27,
		"fns": {
			"initOptions": "ffInitCursorOptions",
			"destroyOptions": "ffDestroyCursorOptions",
			"parseJsonObject": "ffParseCursorJsonObject",
			"printModule": "ffPrintCursor",
			"generateJsonResult": "ffGenerateCursorJsonResult",
			"generateJsonConfig": "ffGenerateCursorJsonConfig"
		},
		"dir": "cursor",
		"icon": "󰆿"
	},
	"Custom": {
		"name": "Custom",
		"description": "Print a custom string, with or without key",
		"displayName": {
			"en": "Custom",
			"ar": "مخصص",
			"cs": "Vlastní",
			"de": "Benutzerdefiniert",
			"es": "Personalizado",
			"fi": "Mukautettu",
			"fr": "Personnalisé",
			"gl": "Personalizado",
			"he": "מותאם אישית",
			"id": "Kustom",
			"it": "Personalizzato",
			"ja": "カスタム",
			"ko": "사용자 정의",
			"pl": "Niestandardowy",
			"pt": "Personalizado",
			"ru": "Пользовательский",
			"tr": "Özel",
			"uk": "Власний",
			"vi": "Tùy chỉnh",
			"zh_CN": "自定义",
			"zh_TW": "自訂"
		},
		"formatArgs": [],
		"defaultOrder": 0,
		"fns": {
			"initOptions": "ffInitCustomOptions",
			"destroyOptions": "ffDestroyCustomOptions",
			"parseJsonObject": "ffParseCustomJsonObject",
			"printModule": "ffPrintCustom",
			"generateJsonResult": "ffGenerateCustomJsonResult",
			"generateJsonConfig": "ffGenerateCustomJsonConfig"
		},
		"dir": "custom",
		"icon": ""
	},
	"DateTime": {
		"name": "DateTime",
		"description": "Print the current date and time",
		"displayName": {
			"en": "Date & Time",
			"ar": "التاريخ والوقت",
			"cs": "Datum a čas",
			"de": "Datum & Uhrzeit",
			"es": "Fecha y hora",
			"fi": "Päivämäärä ja kellonaika",
			"fr": "Date et heure",
			"gl": "Data e hora",
			"he": "תאריך ושעה",
			"id": "Tanggal & Waktu",
			"it": "Data e ora",
			"ja": "日付と時刻",
			"ko": "날짜/시간",
			"pl": "Data i godzina",
			"pt": "Data e hora",
			"ru": "Дата и время",
			"tr": "Tarih ve Saat",
			"uk": "Дата й час",
			"vi": "Ngày giờ",
			"zh_CN": "日期时间",
			"zh_TW": "日期時間"
		},
		"formatArgs": [
			{
				"desc": "Year",
				"name": "year"
			},
			{
				"desc": "Last two digits of year",
				"name": "year-short"
			},
			{
				"desc": "Month",
				"name": "month"
			},
			{
				"desc": "Month with leading zero",
				"name": "month-pretty"
			},
			{
				"desc": "Month name",
				"name": "month-name"
			},
			{
				"desc": "Month name short",
				"name": "month-name-short"
			},
			{
				"desc": "Week number on year",
				"name": "week"
			},
			{
				"desc": "Weekday",
				"name": "weekday"
			},
			{
				"desc": "Weekday short",
				"name": "weekday-short"
			},
			{
				"desc": "Day in year",
				"name": "day-in-year"
			},
			{
				"desc": "Day in month",
				"name": "day-in-month"
			},
			{
				"desc": "Day in week",
				"name": "day-in-week"
			},
			{
				"desc": "Hour",
				"name": "hour"
			},
			{
				"desc": "Hour with leading zero",
				"name": "hour-pretty"
			},
			{
				"desc": "Hour 12h format",
				"name": "hour-12"
			},
			{
				"desc": "Hour 12h format with leading zero",
				"name": "hour-12-pretty"
			},
			{
				"desc": "Minute",
				"name": "minute"
			},
			{
				"desc": "Minute with leading zero",
				"name": "minute-pretty"
			},
			{
				"desc": "Second",
				"name": "second"
			},
			{
				"desc": "Second with leading zero",
				"name": "second-pretty"
			},
			{
				"desc": "Offset from UTC in the ISO 8601 format",
				"name": "offset-from-utc"
			},
			{
				"desc": "Locale-dependent timezone name or abbreviation",
				"name": "timezone-name"
			},
			{
				"desc": "Day in month with leading zero",
				"name": "day-pretty"
			},
			{
				"desc": "AM or PM",
				"name": "am-pm"
			}
		],
		"defaultOrder": 53,
		"fns": {
			"initOptions": "ffInitDateTimeOptions",
			"destroyOptions": "ffDestroyDateTimeOptions",
			"parseJsonObject": "ffParseDateTimeJsonObject",
			"printModule": "ffPrintDateTime",
			"generateJsonResult": "ffGenerateDateTimeJsonResult",
			"generateJsonConfig": "ffGenerateDateTimeJsonConfig"
		},
		"dir": "datetime",
		"icon": ""
	},
	"DE": {
		"name": "DE",
		"description": "Print desktop environment name",
		"displayName": {
			"en": "Desktop Environment",
			"ar": "بيئة سطح المكتب",
			"cs": "Pracovní prostředí",
			"de": "Desktop-Umgebung",
			"es": "Entorno de escritorio",
			"fi": "Työpöytäympäristö",
			"fr": "Environnement de Bureau",
			"gl": "Contorno do Escritorio",
			"he": "סביבת שולחן עבודה",
			"id": "Lingkungan Desktop",
			"it": "Ambiente Desktop",
			"ja": "デスクトップ環境",
			"ko": "데스크탑 환경",
			"pl": "Środowisko graficzne",
			"pt": "Ambiente de desktop",
			"ru": "Рабочее окружение",
			"tr": "Masaüstü Ortamı",
			"uk": "Стільниче середовище",
			"vi": "Môi trường desktop",
			"zh_CN": "桌面环境",
			"zh_TW": "桌面環境"
		},
		"formatArgs": [
			{
				"desc": "DE process name",
				"name": "process-name"
			},
			{
				"desc": "DE pretty name",
				"name": "pretty-name"
			},
			{
				"desc": "DE version",
				"name": "version"
			}
		],
		"defaultOrder": 21,
		"fns": {
			"initOptions": "ffInitDEOptions",
			"destroyOptions": "ffDestroyDEOptions",
			"parseJsonObject": "ffParseDEJsonObject",
			"printModule": "ffPrintDE",
			"generateJsonResult": "ffGenerateDEJsonResult",
			"generateJsonConfig": "ffGenerateDEJsonConfig"
		},
		"dir": "de",
		"icon": ""
	},
	"Disk": {
		"name": "Disk",
		"description": "Print partitions, space usage, file system, etc",
		"displayName": {
			"en": "Disk",
			"ar": "القرص",
			"cs": "Disk",
			"de": "Festplatte",
			"es": "Disco",
			"fi": "Levy",
			"fr": "Disque",
			"gl": "Disco",
			"he": "דיסק",
			"id": "Disk",
			"it": "Disco",
			"ja": "ディスク",
			"ko": "디스크",
			"pl": "Dysk",
			"pt": "Disco",
			"ru": "Диск",
			"tr": "Disk",
			"uk": "Диск",
			"vi": "Ổ đĩa",
			"zh_CN": "磁盘分区",
			"zh_TW": "硬碟分割"
		},
		"formatArgs": [
			{
				"desc": "Size used (formatted)",
				"name": "size-used"
			},
			{
				"desc": "Size total (formatted)",
				"name": "size-total"
			},
			{
				"desc": "Size percentage num",
				"name": "size-percentage"
			},
			{
				"desc": "Files used",
				"name": "files-used"
			},
			{
				"desc": "Files total",
				"name": "files-total"
			},
			{
				"desc": "Files percentage num",
				"name": "files-percentage"
			},
			{
				"desc": "True if external volume",
				"name": "is-external"
			},
			{
				"desc": "True if hidden volume",
				"name": "is-hidden"
			},
			{
				"desc": "Filesystem *",
				"name": "filesystem"
			},
			{
				"desc": "Label / name *",
				"name": "name"
			},
			{
				"desc": "True if read-only",
				"name": "is-readonly"
			},
			{
				"desc": "Create time in local timezone",
				"name": "create-time"
			},
			{
				"desc": "Size percentage bar",
				"name": "size-percentage-bar"
			},
			{
				"desc": "Files percentage bar",
				"name": "files-percentage-bar"
			},
			{
				"desc": "Days after creation",
				"name": "days"
			},
			{
				"desc": "Hours after creation",
				"name": "hours"
			},
			{
				"desc": "Minutes after creation",
				"name": "minutes"
			},
			{
				"desc": "Seconds after creation",
				"name": "seconds"
			},
			{
				"desc": "Milliseconds after creation",
				"name": "milliseconds"
			},
			{
				"desc": "Mount point / drive letter *",
				"name": "mountpoint"
			},
			{
				"desc": "Mount from (device path) *",
				"name": "mount-from"
			},
			{
				"desc": "Years integer after creation",
				"name": "years"
			},
			{
				"desc": "Days of year after creation",
				"name": "days-of-year"
			},
			{
				"desc": "Years fraction after creation",
				"name": "years-fraction"
			},
			{
				"desc": "Size free (formatted)",
				"name": "size-free"
			},
			{
				"desc": "Size used (in bytes)",
				"name": "bytes-used"
			},
			{
				"desc": "Size total (in bytes)",
				"name": "bytes-total"
			}
		],
		"defaultOrder": 42,
		"fns": {
			"initOptions": "ffInitDiskOptions",
			"destroyOptions": "ffDestroyDiskOptions",
			"parseJsonObject": "ffParseDiskJsonObject",
			"printModule": "ffPrintDisk",
			"generateJsonResult": "ffGenerateDiskJsonResult",
			"generateJsonConfig": "ffGenerateDiskJsonConfig"
		},
		"dir": "disk",
		"icon": ""
	},
	"DiskIO": {
		"name": "DiskIO",
		"description": "Print physical disk I/O throughput",
		"displayName": {
			"en": "Disk I/O",
			"ar": "إدخال/إخراج القرص",
			"cs": "Diskové I/O",
			"de": "Festplatten I/O",
			"es": "E/S del disco",
			"fi": "Levyn I/O",
			"fr": "Entrée/Sortie disque",
			"gl": "E/S do disco",
			"he": "קלט/פלט דיסק",
			"id": "I/O Disk",
			"it": "I/O del disco",
			"ja": "ディスク I/O",
			"ko": "디스크 I/O",
			"pl": "Dysk I/O",
			"pt": "Disco I/O",
			"ru": "Дисковый I/O",
			"tr": "Disk G/Ç",
			"uk": "Диск В/В",
			"vi": "Đĩa I/O",
			"zh_CN": "磁盘 I/O",
			"zh_TW": "磁碟 I/O"
		},
		"formatArgs": [
			{
				"desc": "Size of data read [per second] (formatted)",
				"name": "size-read"
			},
			{
				"desc": "Size of data written [per second] (formatted)",
				"name": "size-written"
			},
			{
				"desc": "Device name *",
				"name": "name"
			},
			{
				"desc": "Device raw file path *",
				"name": "dev-path"
			},
			{
				"desc": "Size of data read [per second] (in bytes)",
				"name": "bytes-read"
			},
			{
				"desc": "Size of data written [per second] (in bytes)",
				"name": "bytes-written"
			},
			{
				"desc": "Number of reads",
				"name": "read-count"
			},
			{
				"desc": "Number of writes",
				"name": "write-count"
			}
		],
		"defaultOrder": 68,
		"fns": {
			"initOptions": "ffInitDiskIOOptions",
			"destroyOptions": "ffDestroyDiskIOOptions",
			"parseJsonObject": "ffParseDiskIOJsonObject",
			"printModule": "ffPrintDiskIO",
			"generateJsonResult": "ffGenerateDiskIOJsonResult",
			"generateJsonConfig": "ffGenerateDiskIOJsonConfig"
		},
		"dir": "diskio",
		"icon": "󰓅"
	},
	"Display": {
		"name": "Display",
		"description": "Print resolutions, refresh rates, etc",
		"displayName": {
			"en": "Display",
			"ar": "الشاشة",
			"cs": "Displej",
			"de": "Anzeige",
			"es": "Pantalla",
			"fi": "Näyttö",
			"fr": "Écran",
			"gl": "Pantalla",
			"he": "תצוגה",
			"id": "Tampilan",
			"it": "Display",
			"ja": "ディスプレイ",
			"ko": "디스플레이",
			"pl": "Wyświetlacz",
			"pt": "Tela",
			"ru": "Дисплей",
			"tr": "Ekran",
			"uk": "Дисплей",
			"vi": "Hiển thị",
			"zh_CN": "显示器",
			"zh_TW": "顯示器"
		},
		"formatArgs": [
			{
				"desc": "Screen configured width (in pixels)",
				"name": "width"
			},
			{
				"desc": "Screen configured height (in pixels)",
				"name": "height"
			},
			{
				"desc": "Screen configured refresh rate (in Hz)",
				"name": "refresh-rate"
			},
			{
				"desc": "Screen scaled width (in pixels)",
				"name": "scaled-width"
			},
			{
				"desc": "Screen scaled height (in pixels)",
				"name": "scaled-height"
			},
			{
				"desc": "Screen name *",
				"name": "name"
			},
			{
				"desc": "Screen type (Built-in or External) *",
				"name": "type"
			},
			{
				"desc": "Screen rotation (in degrees)",
				"name": "rotation"
			},
			{
				"desc": "True if being the primary screen",
				"name": "is-primary"
			},
			{
				"desc": "Screen physical width (in millimeters)",
				"name": "physical-width"
			},
			{
				"desc": "Screen physical height (in millimeters)",
				"name": "physical-height"
			},
			{
				"desc": "Physical diagonal length in inches",
				"name": "inch"
			},
			{
				"desc": "Pixels per inch (PPI)",
				"name": "ppi"
			},
			{
				"desc": "Bits per color channel",
				"name": "bit-depth"
			},
			{
				"desc": "True if high dynamic range (HDR) mode is enabled",
				"name": "hdr-enabled"
			},
			{
				"desc": "Year of manufacturing",
				"name": "manufacture-year"
			},
			{
				"desc": "Nth week of manufacturing in the year",
				"name": "manufacture-week"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			},
			{
				"desc": "The platform API used when detecting the display",
				"name": "platform-api"
			},
			{
				"desc": "True if the display is HDR compatible",
				"name": "hdr-compatible"
			},
			{
				"desc": "HiDPI scale factor",
				"name": "scale-factor"
			},
			{
				"desc": "Screen preferred width (in pixels)",
				"name": "preferred-width"
			},
			{
				"desc": "Screen preferred height (in pixels)",
				"name": "preferred-height"
			},
			{
				"desc": "Screen preferred refresh rate (in Hz)",
				"name": "preferred-refresh-rate"
			},
			{
				"desc": "DPI",
				"name": "dpi"
			}
		],
		"defaultOrder": 17,
		"fns": {
			"initOptions": "ffInitDisplayOptions",
			"destroyOptions": "ffDestroyDisplayOptions",
			"parseJsonObject": "ffParseDisplayJsonObject",
			"printModule": "ffPrintDisplay",
			"generateJsonResult": "ffGenerateDisplayJsonResult",
			"generateJsonConfig": "ffGenerateDisplayJsonConfig"
		},
		"dir": "display",
		"icon": "󰍹"
	},
	"DNS": {
		"name": "DNS",
		"description": "Print configured DNS servers",
		"displayName": {
			"en": "DNS",
			"ar": "DNS",
			"cs": "DNS",
			"de": "DNS",
			"es": "DNS",
			"fi": "DNS",
			"fr": "DNS",
			"gl": "DNS",
			"he": "DNS",
			"id": "DNS",
			"it": "DNS",
			"ja": "DNS",
			"ko": "DNS",
			"pl": "DNS",
			"pt": "DNS",
			"ru": "DNS",
			"tr": "DNS",
			"uk": "DNS",
			"vi": "DNS",
			"zh_CN": "DNS",
			"zh_TW": "DNS"
		},
		"formatArgs": [
			{
				"desc": "DNS result",
				"name": "result"
			}
		],
		"defaultOrder": 51,
		"fns": {
			"initOptions": "ffInitDNSOptions",
			"destroyOptions": "ffDestroyDNSOptions",
			"parseJsonObject": "ffParseDNSJsonObject",
			"printModule": "ffPrintDNS",
			"generateJsonResult": "ffGenerateDNSJsonResult",
			"generateJsonConfig": "ffGenerateDNSJsonConfig"
		},
		"dir": "dns",
		"icon": "󰇖"
	},
	"Editor": {
		"name": "Editor",
		"description": "Print information about the default editor ($VISUAL or $EDITOR)",
		"displayName": {
			"en": "Editor",
			"ar": "المحرر",
			"cs": "Editor",
			"de": "Editor",
			"es": "Editor",
			"fi": "Editori",
			"fr": "Éditeur",
			"gl": "Editor",
			"he": "עורך",
			"id": "Editor",
			"it": "Editor",
			"ja": "エディター",
			"ko": "편집기",
			"pl": "Edytor",
			"pt": "Editor",
			"ru": "Редактор",
			"tr": "Düzenleyici",
			"uk": "Редактор",
			"vi": "Trình soạn thảo",
			"zh_CN": "编辑器",
			"zh_TW": "編輯器"
		},
		"formatArgs": [
			{
				"desc": "Type (Visual / Editor)",
				"name": "type"
			},
			{
				"desc": "Name",
				"name": "name"
			},
			{
				"desc": "Exe name of real path",
				"name": "exe-name"
			},
			{
				"desc": "Full path of real path",
				"name": "path"
			},
			{
				"desc": "Version",
				"name": "version"
			}
		],
		"defaultOrder": 16,
		"fns": {
			"initOptions": "ffInitEditorOptions",
			"destroyOptions": "ffDestroyEditorOptions",
			"parseJsonObject": "ffParseEditorJsonObject",
			"printModule": "ffPrintEditor",
			"generateJsonResult": "ffGenerateEditorJsonResult",
			"generateJsonConfig": "ffGenerateEditorJsonConfig"
		},
		"dir": "editor",
		"icon": "󱞎"
	},
	"Font": {
		"name": "Font",
		"description": "Print system font names",
		"displayName": {
			"en": "Font",
			"ar": "الخط",
			"cs": "Písmo",
			"de": "Schriftart",
			"es": "Fuente",
			"fi": "Fontti",
			"fr": "Police",
			"gl": "Fonte",
			"he": "גופן",
			"id": "Font",
			"it": "Carattere",
			"ja": "フォント",
			"ko": "글꼴",
			"pl": "Czcionka",
			"pt": "Fonte",
			"ru": "Шрифт",
			"tr": "Yazı Tipi",
			"uk": "Шрифт",
			"vi": "Phông chữ",
			"zh_CN": "字体",
			"zh_TW": "字型"
		},
		"formatArgs": [
			{
				"desc": "Font 1",
				"name": "font1"
			},
			{
				"desc": "Font 2",
				"name": "font2"
			},
			{
				"desc": "Font 3",
				"name": "font3"
			},
			{
				"desc": "Font 4",
				"name": "font4"
			},
			{
				"desc": "Combined fonts for display",
				"name": "combined"
			}
		],
		"defaultOrder": 26,
		"fns": {
			"initOptions": "ffInitFontOptions",
			"destroyOptions": "ffDestroyFontOptions",
			"parseJsonObject": "ffParseFontJsonObject",
			"printModule": "ffPrintFont",
			"generateJsonResult": "ffGenerateFontJsonResult",
			"generateJsonConfig": "ffGenerateFontJsonConfig"
		},
		"dir": "font",
		"icon": ""
	},
	"Gamepad": {
		"name": "Gamepad",
		"description": "List connected gamepads",
		"displayName": {
			"en": "Gamepad",
			"ar": "يد التحكم",
			"cs": "Gamepad",
			"de": "Gamepad",
			"es": "Gamepad",
			"fi": "Peliohjain",
			"fr": "Manette",
			"gl": "Gamepad",
			"he": "משטח משחק",
			"id": "Gamepad",
			"it": "Gamepad",
			"ja": "ゲームパッド",
			"ko": "게임패드",
			"pl": "Gamepad",
			"pt": "Gamepad",
			"ru": "Геймпад",
			"tr": "Oyun Kumandası",
			"uk": "Геймпад",
			"vi": "Tay cầm chơi game",
			"zh_CN": "游戏手柄",
			"zh_TW": "遊戲手把"
		},
		"formatArgs": [
			{
				"desc": "Name",
				"name": "name"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			},
			{
				"desc": "Battery percentage num",
				"name": "battery-percentage"
			},
			{
				"desc": "Battery percentage bar",
				"name": "battery-percentage-bar"
			}
		],
		"defaultOrder": 63,
		"fns": {
			"initOptions": "ffInitGamepadOptions",
			"destroyOptions": "ffDestroyGamepadOptions",
			"parseJsonObject": "ffParseGamepadJsonObject",
			"printModule": "ffPrintGamepad",
			"generateJsonResult": "ffGenerateGamepadJsonResult",
			"generateJsonConfig": "ffGenerateGamepadJsonConfig"
		},
		"dir": "gamepad",
		"icon": "󰺵"
	},
	"GPU": {
		"name": "GPU",
		"description": "Print GPU names, memory sizes, types, etc",
		"displayName": {
			"en": "GPU",
			"ar": "معالج الرسوميات",
			"cs": "GPU",
			"de": "GPU",
			"es": "GPU",
			"fi": "Grafiikkasuoritin",
			"fr": "GPU",
			"gl": "GPU",
			"he": "מעבד גרפי",
			"id": "GPU",
			"it": "GPU",
			"ja": "GPU",
			"ko": "GPU",
			"pl": "GPU",
			"pt": "GPU",
			"ru": "Видеокарта",
			"tr": "GPU",
			"uk": "GPU",
			"vi": "GPU",
			"zh_CN": "显卡",
			"zh_TW": "顯卡"
		},
		"formatArgs": [
			{
				"desc": "GPU vendor",
				"name": "vendor"
			},
			{
				"desc": "GPU name",
				"name": "name"
			},
			{
				"desc": "GPU driver",
				"name": "driver"
			},
			{
				"desc": "GPU temperature",
				"name": "temperature"
			},
			{
				"desc": "GPU core count",
				"name": "core-count"
			},
			{
				"desc": "GPU type",
				"name": "type"
			},
			{
				"desc": "GPU total dedicated memory",
				"name": "dedicated-total"
			},
			{
				"desc": "GPU used dedicated memory",
				"name": "dedicated-used"
			},
			{
				"desc": "GPU total shared memory",
				"name": "shared-total"
			},
			{
				"desc": "GPU used shared memory",
				"name": "shared-used"
			},
			{
				"desc": "The platform API used when detecting the GPU",
				"name": "platform-api"
			},
			{
				"desc": "Current frequency in GHz",
				"name": "frequency"
			},
			{
				"desc": "GPU vendor specific index",
				"name": "index"
			},
			{
				"desc": "Dedicated memory usage percentage num",
				"name": "dedicated-percentage-num"
			},
			{
				"desc": "Dedicated memory usage percentage bar",
				"name": "dedicated-percentage-bar"
			},
			{
				"desc": "Shared memory usage percentage num",
				"name": "shared-percentage-num"
			},
			{
				"desc": "Shared memory usage percentage bar",
				"name": "shared-percentage-bar"
			},
			{
				"desc": "Core usage percentage num",
				"name": "core-usage-num"
			},
			{
				"desc": "Core usage percentage bar",
				"name": "core-usage-bar"
			},
			{
				"desc": "Memory type (Windows only)",
				"name": "memory-type"
			},
			{
				"desc": "PCIe maximum speed in gen and lanes",
				"name": "pcie-max-speed"
			},
			{
				"desc": "PCIe current speed in gen and lanes",
				"name": "pcie-curr-speed"
			}
		],
		"defaultOrder": 36,
		"fns": {
			"initOptions": "ffInitGPUOptions",
			"destroyOptions": "ffDestroyGPUOptions",
			"parseJsonObject": "ffParseGPUJsonObject",
			"printModule": "ffPrintGPU",
			"generateJsonResult": "ffGenerateGPUJsonResult",
			"generateJsonConfig": "ffGenerateGPUJsonConfig"
		},
		"dir": "gpu",
		"icon": "󰾲"
	},
	"Host": {
		"name": "Host",
		"description": "Print your computer's product name",
		"displayName": {
			"en": "Host",
			"ar": "المضيف",
			"cs": "Hostitel",
			"de": "Rechner",
			"es": "Host",
			"fi": "Isäntä",
			"fr": "Hôte",
			"gl": "Host",
			"he": "מארח",
			"id": "Host",
			"it": "Host",
			"ja": "ホスト",
			"ko": "호스트",
			"pl": "Host",
			"pt": "Host",
			"ru": "Модель",
			"tr": "Cihaz",
			"uk": "Хост",
			"vi": "Máy chủ",
			"zh_CN": "主机",
			"zh_TW": "主機"
		},
		"formatArgs": [
			{
				"desc": "Product family",
				"name": "family"
			},
			{
				"desc": "Product name",
				"name": "name"
			},
			{
				"desc": "Product version",
				"name": "version"
			},
			{
				"desc": "Product sku",
				"name": "sku"
			},
			{
				"desc": "Product vendor",
				"name": "vendor"
			},
			{
				"desc": "Product serial number",
				"name": "serial"
			},
			{
				"desc": "Product uuid",
				"name": "uuid"
			}
		],
		"defaultOrder": 4,
		"fns": {
			"initOptions": "ffInitHostOptions",
			"destroyOptions": "ffDestroyHostOptions",
			"parseJsonObject": "ffParseHostJsonObject",
			"printModule": "ffPrintHost",
			"generateJsonResult": "ffGenerateHostJsonResult",
			"generateJsonConfig": "ffGenerateHostJsonConfig"
		},
		"dir": "host",
		"icon": "󰌢"
	},
	"Icons": {
		"name": "Icons",
		"description": "Print icon style name",
		"displayName": {
			"en": "Icons",
			"ar": "الأيقونات",
			"cs": "Ikony",
			"de": "Symbole",
			"es": "Iconos",
			"fi": "Kuvakkeet",
			"fr": "Icônes",
			"gl": "Iconas",
			"he": "סמלים",
			"id": "Ikon",
			"it": "Icone",
			"ja": "アイコン",
			"ko": "아이콘",
			"pl": "Ikony",
			"pt": "Ícones",
			"ru": "Иконки",
			"tr": "Simgeler",
			"uk": "Піктограми",
			"vi": "Biểu tượng",
			"zh_CN": "图标",
			"zh_TW": "圖示"
		},
		"formatArgs": [
			{
				"desc": "Icons part 1",
				"name": "icons1"
			},
			{
				"desc": "Icons part 2",
				"name": "icons2"
			}
		],
		"defaultOrder": 25,
		"fns": {
			"initOptions": "ffInitIconsOptions",
			"destroyOptions": "ffDestroyIconsOptions",
			"parseJsonObject": "ffParseIconsJsonObject",
			"printModule": "ffPrintIcons",
			"generateJsonResult": "ffGenerateIconsJsonResult",
			"generateJsonConfig": "ffGenerateIconsJsonConfig"
		},
		"dir": "icons",
		"icon": ""
	},
	"InitSystem": {
		"name": "InitSystem",
		"description": "Print init system (pid 1) name and version",
		"displayName": {
			"en": "Init System",
			"ar": "نظام الإقلاع",
			"cs": "Init systém",
			"de": "Init-System",
			"es": "Sistema de inicio",
			"fi": "Init-järjestelmä",
			"fr": "Système d'init",
			"gl": "Sistema de inicio",
			"he": "מערכת אתחול",
			"id": "Sistem Init",
			"it": "Sistema di init",
			"ja": "initシステム",
			"ko": "초기화 시스템",
			"pl": "System init",
			"pt": "Sistema de inicialização",
			"ru": "Система инициализации",
			"tr": "Init Sistemi",
			"uk": "Init-система",
			"vi": "Hệ thống init",
			"zh_CN": "Init 系统",
			"zh_TW": "Init 系統"
		},
		"formatArgs": [
			{
				"desc": "Init system name",
				"name": "name"
			},
			{
				"desc": "Init system exe path",
				"name": "exe"
			},
			{
				"desc": "Init system version path",
				"name": "version"
			},
			{
				"desc": "Init system pid",
				"name": "pid"
			}
		],
		"defaultOrder": 10,
		"fns": {
			"initOptions": "ffInitInitSystemOptions",
			"destroyOptions": "ffDestroyInitSystemOptions",
			"parseJsonObject": "ffParseInitSystemJsonObject",
			"printModule": "ffPrintInitSystem",
			"generateJsonResult": "ffGenerateInitSystemJsonResult",
			"generateJsonConfig": "ffGenerateInitSystemJsonConfig"
		},
		"dir": "initsystem",
		"icon": "󰿄"
	},
	"Kernel": {
		"name": "Kernel",
		"description": "Print system kernel version",
		"displayName": {
			"en": "Kernel",
			"ar": "النواة",
			"cs": "Jádro",
			"de": "Kernel",
			"es": "Kernel",
			"fi": "Ydin",
			"fr": "Kernel",
			"gl": "Kernel",
			"he": "ליבה",
			"id": "Kernel",
			"it": "Kernel",
			"ja": "カーネル",
			"ko": "커널",
			"pl": "Jądro",
			"pt": "Kernel",
			"ru": "Ядро",
			"tr": "Çekirdek",
			"uk": "Ядро",
			"vi": "Nhân",
			"zh_CN": "内核",
			"zh_TW": "核心"
		},
		"formatArgs": [
			{
				"desc": "Sysname",
				"name": "sysname"
			},
			{
				"desc": "Release",
				"name": "release"
			},
			{
				"desc": "Version",
				"name": "version"
			},
			{
				"desc": "Architecture",
				"name": "arch"
			},
			{
				"desc": "Page size",
				"name": "page-size"
			}
		],
		"defaultOrder": 9,
		"fns": {
			"initOptions": "ffInitKernelOptions",
			"destroyOptions": "ffDestroyKernelOptions",
			"parseJsonObject": "ffParseKernelJsonObject",
			"printModule": "ffPrintKernel",
			"generateJsonResult": "ffGenerateKernelJsonResult",
			"generateJsonConfig": "ffGenerateKernelJsonConfig"
		},
		"dir": "kernel",
		"icon": ""
	},
	"Keyboard": {
		"name": "Keyboard",
		"description": "List connected keyboards",
		"displayName": {
			"en": "Keyboard",
			"ar": "لوحة المفاتيح",
			"cs": "Klávesnice",
			"de": "Tastatur",
			"es": "Teclado",
			"fi": "Näppäimistö",
			"fr": "Clavier",
			"gl": "Teclado",
			"he": "מקלדת",
			"id": "Papan Ketik",
			"it": "Tastiera",
			"ja": "キーボード",
			"ko": "키보드",
			"pl": "Klawiatura",
			"pt": "Teclado",
			"ru": "Клавиатура",
			"tr": "Klavye",
			"uk": "Клавіатура",
			"vi": "Bàn phím",
			"zh_CN": "键盘",
			"zh_TW": "鍵盤"
		},
		"formatArgs": [
			{
				"desc": "Name",
				"name": "name"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			}
		],
		"defaultOrder": 65,
		"fns": {
			"initOptions": "ffInitKeyboardOptions",
			"destroyOptions": "ffDestroyKeyboardOptions",
			"parseJsonObject": "ffParseKeyboardJsonObject",
			"printModule": "ffPrintKeyboard",
			"generateJsonResult": "ffGenerateKeyboardJsonResult",
			"generateJsonConfig": "ffGenerateKeyboardJsonConfig"
		},
		"dir": "keyboard",
		"icon": ""
	},
	"LM": {
		"name": "LM",
		"description": "Print login manager (desktop manager) name and version",
		"displayName": {
			"en": "Login Manager",
			"ar": "مدير تسجيل الدخول",
			"cs": "Správce přihlášení",
			"de": "Anmeldemanager",
			"es": "Gestor de inicio de sesión",
			"fi": "Sisäänkirjautumishallinta",
			"fr": "Gestionnaire de connexion",
			"gl": "Xestor de inicio de sesión",
			"he": "מנהל התחברות",
			"id": "Manajer Login",
			"it": "Gestore di accesso",
			"ja": "ログインマネージャー",
			"ko": "로그인 관리자",
			"pl": "Menedżer logowania",
			"pt": "Gerenciador de login",
			"ru": "Менеджер входа",
			"tr": "Giriş Yöneticisi",
			"uk": "Менеджер входу",
			"vi": "Trình quản lý đăng nhập",
			"zh_CN": "登录管理器",
			"zh_TW": "登入管理器"
		},
		"formatArgs": [
			{
				"desc": "LM service / process name",
				"name": "service"
			},
			{
				"desc": "LM pretty name",
				"name": "pretty-name"
			},
			{
				"desc": "LM version",
				"name": "version"
			}
		],
		"defaultOrder": 20,
		"fns": {
			"initOptions": "ffInitLMOptions",
			"destroyOptions": "ffDestroyLMOptions",
			"parseJsonObject": "ffParseLMJsonObject",
			"printModule": "ffPrintLM",
			"generateJsonResult": "ffGenerateLMJsonResult",
			"generateJsonConfig": "ffGenerateLMJsonConfig"
		},
		"dir": "lm",
		"icon": "󰧨"
	},
	"Loadavg": {
		"name": "Loadavg",
		"description": "Print system load averages",
		"displayName": {
			"en": "Load Average",
			"ar": "متوسط الحمل",
			"cs": "Průměrná zátěž",
			"de": "Systemlast",
			"es": "Promedio de carga",
			"fi": "Kuormituksen Keskiarvo",
			"fr": "Charge moyenne",
			"gl": "Carga media",
			"he": "עומס ממוצע",
			"id": "Beban Rata-rata",
			"it": "Carico medio",
			"ja": "ロードアベレージ",
			"ko": "시스템 부하 평균",
			"pl": "Średnie obciążenie",
			"pt": "Média de carga",
			"ru": "Средняя нагрузка",
			"tr": "Sistem Yükü",
			"uk": "Середнє навантаження",
			"vi": "Tải trung bình",
			"zh_CN": "系统负载",
			"zh_TW": "系統負載"
		},
		"formatArgs": [
			{
				"desc": "Load average over 1min",
				"name": "loadavg1"
			},
			{
				"desc": "Load average over 5min",
				"name": "loadavg2"
			},
			{
				"desc": "Load average over 15min",
				"name": "loadavg3"
			}
		],
		"defaultOrder": 12,
		"fns": {
			"initOptions": "ffInitLoadavgOptions",
			"destroyOptions": "ffDestroyLoadavgOptions",
			"parseJsonObject": "ffParseLoadavgJsonObject",
			"printModule": "ffPrintLoadavg",
			"generateJsonResult": "ffGenerateLoadavgJsonResult",
			"generateJsonConfig": "ffGenerateLoadavgJsonConfig"
		},
		"dir": "loadavg",
		"icon": ""
	},
	"Locale": {
		"name": "Locale",
		"description": "Print system locale name",
		"displayName": {
			"en": "Locale",
			"ar": "اللغة",
			"cs": "Národní prostředí",
			"de": "Sprachraum",
			"es": "Configuración regional",
			"fi": "Alueasetus",
			"fr": "Paramètres régionaux",
			"gl": "Configuración rexional",
			"he": "לוקאל",
			"id": "Lokal",
			"it": "Impostazioni locali",
			"ja": "ロケール",
			"ko": "로케일",
			"pl": "Ustawienia regionalne",
			"pt": "Configuração regional",
			"ru": "Локаль",
			"tr": "Yerel Ayar",
			"uk": "Локаль",
			"vi": "Bản địa",
			"zh_CN": "语言环境",
			"zh_TW": "語言環境"
		},
		"formatArgs": [
			{
				"desc": "Locale code",
				"name": "result"
			}
		],
		"defaultOrder": 54,
		"fns": {
			"initOptions": "ffInitLocaleOptions",
			"destroyOptions": "ffDestroyLocaleOptions",
			"parseJsonObject": "ffParseLocaleJsonObject",
			"printModule": "ffPrintLocale",
			"generateJsonResult": "ffGenerateLocaleJsonResult",
			"generateJsonConfig": "ffGenerateLocaleJsonConfig"
		},
		"dir": "locale",
		"icon": ""
	},
	"LocalIP": {
		"name": "LocalIp",
		"description": "List local IP addresses (IPv4 or IPv6), MAC addresses, etc",
		"displayName": {
			"en": "Local IP",
			"ar": "عنوان IP المحلي",
			"cs": "Místní IP",
			"de": "Lokale IP",
			"es": "IP local",
			"fi": "Paikallinen IP",
			"fr": "IP locale",
			"gl": "IP local",
			"he": "IP מקומי",
			"id": "IP Lokal",
			"it": "IP locale",
			"ja": "ローカル IP",
			"ko": "로컬 IP",
			"pl": "Lokalny adres IP",
			"pt": "IP local",
			"ru": "Локальный IP",
			"tr": "Yerel IP",
			"uk": "Локальна IP",
			"vi": "IP cục bộ",
			"zh_CN": "本地 IP",
			"zh_TW": "區域 IP"
		},
		"formatArgs": [
			{
				"desc": "IPv4 address",
				"name": "ipv4"
			},
			{
				"desc": "IPv6 address",
				"name": "ipv6"
			},
			{
				"desc": "MAC address *",
				"name": "mac"
			},
			{
				"desc": "Interface name *",
				"name": "ifname"
			},
			{
				"desc": "Is default route",
				"name": "is-default-route"
			},
			{
				"desc": "MTU size in bytes",
				"name": "mtu"
			},
			{
				"desc": "Link speed (formatted)",
				"name": "speed"
			},
			{
				"desc": "Interface flags",
				"name": "flags"
			}
		],
		"defaultOrder": 50,
		"fns": {
			"initOptions": "ffInitLocalIpOptions",
			"destroyOptions": "ffDestroyLocalIpOptions",
			"parseJsonObject": "ffParseLocalIpJsonObject",
			"printModule": "ffPrintLocalIp",
			"generateJsonResult": "ffGenerateLocalIpJsonResult",
			"generateJsonConfig": "ffGenerateLocalIpJsonConfig"
		},
		"dir": "localip",
		"icon": "󰩟"
	},
	"Logo": {
		"name": "Logo",
		"description": "Query built-in logo for JSON output",
		"displayName": {
			"en": "Logo",
			"ar": "الشعار",
			"cs": "Logo",
			"de": "Logo",
			"es": "Logo",
			"fi": "Logo",
			"fr": "Logo",
			"gl": "Logo",
			"he": "לוגו",
			"id": "Logo",
			"it": "Logo",
			"ja": "ロゴ",
			"ko": "로고",
			"pl": "Logo",
			"pt": "Logo",
			"ru": "Логотип",
			"tr": "Logo",
			"uk": "Логотип",
			"vi": "Logo",
			"zh_CN": "徽标",
			"zh_TW": "標誌"
		},
		"formatArgs": [],
		"defaultOrder": 0,
		"fns": {
			"initOptions": "ffInitLogoOptions",
			"destroyOptions": "ffDestroyLogoOptions",
			"parseJsonObject": "ffParseLogoJsonObject",
			"printModule": "ffPrintLogo",
			"generateJsonResult": "ffGenerateLogoJsonResult",
			"generateJsonConfig": null
		},
		"dir": "logo",
		"icon": null
	},
	"Media": {
		"name": "Media",
		"description": "Print the name of the currently playing song",
		"displayName": {
			"en": "Media",
			"ar": "الوسائط",
			"cs": "Média",
			"de": "Medien",
			"es": "Multimedia",
			"fi": "Multimedia",
			"fr": "Médias",
			"gl": "Multimedia",
			"he": "מדיה",
			"id": "Media",
			"it": "Media",
			"ja": "メディア",
			"ko": "미디어",
			"pl": "Media",
			"pt": "Mídia",
			"ru": "Медиа",
			"tr": "Medya",
			"uk": "Медіа",
			"vi": "Phương tiện",
			"zh_CN": "媒体",
			"zh_TW": "媒體"
		},
		"formatArgs": [
			{
				"desc": "Pretty media name",
				"name": "combined"
			},
			{
				"desc": "Media name",
				"name": "title"
			},
			{
				"desc": "Artist name",
				"name": "artist"
			},
			{
				"desc": "Album name",
				"name": "album"
			},
			{
				"desc": "Status",
				"name": "status"
			},
			{
				"desc": "Progress in text",
				"name": "progress"
			},
			{
				"desc": "Progress in percentage (number)",
				"name": "progress-num"
			},
			{
				"desc": "Progress in percentage (bar)",
				"name": "progress-bar"
			},
			{
				"desc": "Player name",
				"name": "player-name"
			},
			{
				"desc": "Player ID",
				"name": "player-id"
			},
			{
				"desc": "URL",
				"name": "url"
			}
		],
		"defaultOrder": 48,
		"fns": {
			"initOptions": "ffInitMediaOptions",
			"destroyOptions": "ffDestroyMediaOptions",
			"parseJsonObject": "ffParseMediaJsonObject",
			"printModule": "ffPrintMedia",
			"generateJsonResult": "ffGenerateMediaJsonResult",
			"generateJsonConfig": "ffGenerateMediaJsonConfig"
		},
		"dir": "media",
		"icon": ""
	},
	"Memory": {
		"name": "Memory",
		"description": "Print system memory usage information",
		"displayName": {
			"en": "Memory",
			"ar": "الذاكرة",
			"cs": "Paměť",
			"de": "Speicher",
			"es": "Memoria",
			"fi": "Keskusmuisti",
			"fr": "Mémoire",
			"gl": "Memoria",
			"he": "זיכרון",
			"id": "Memori",
			"it": "Memoria",
			"ja": "メモリ",
			"ko": "메모리",
			"pl": "Pamięć",
			"pt": "Memória",
			"ru": "Память",
			"tr": "Bellek",
			"uk": "Пам'ять",
			"vi": "Bộ nhớ",
			"zh_CN": "内存",
			"zh_TW": "記憶體"
		},
		"formatArgs": [
			{
				"desc": "Used size",
				"name": "used"
			},
			{
				"desc": "Total size",
				"name": "total"
			},
			{
				"desc": "Percentage used (num)",
				"name": "percentage"
			},
			{
				"desc": "Percentage used (bar)",
				"name": "percentage-bar"
			}
		],
		"defaultOrder": 39,
		"fns": {
			"initOptions": "ffInitMemoryOptions",
			"destroyOptions": "ffDestroyMemoryOptions",
			"parseJsonObject": "ffParseMemoryJsonObject",
			"printModule": "ffPrintMemory",
			"generateJsonResult": "ffGenerateMemoryJsonResult",
			"generateJsonConfig": "ffGenerateMemoryJsonConfig"
		},
		"dir": "memory",
		"icon": ""
	},
	"Monitor": {
		"name": "Monitor",
		"description": "Same as Display module, but with a different default output format",
		"displayName": {
			"en": "Monitor",
			"ar": "الشاشة",
			"cs": "Monitor",
			"de": "Monitor",
			"es": "Monitor",
			"fi": "Monitori",
			"fr": "Moniteur",
			"gl": "Monitor",
			"he": "צג",
			"id": "Monitor",
			"it": "Monitor",
			"ja": "モニター",
			"ko": "모니터",
			"pl": "Monitor",
			"pt": "Monitor",
			"ru": "Монитор",
			"tr": "Monitör",
			"uk": "Монітор",
			"vi": "Màn hình",
			"zh_CN": "监视器",
			"zh_TW": "監視器"
		},
		"formatArgs": [
			{
				"desc": "Display name *",
				"name": "name"
			},
			{
				"desc": "Native resolution width in pixels",
				"name": "width"
			},
			{
				"desc": "Native resolution height in pixels",
				"name": "height"
			},
			{
				"desc": "Physical width in millimeters",
				"name": "physical-width"
			},
			{
				"desc": "Physical height in millimeters",
				"name": "physical-height"
			},
			{
				"desc": "Physical diagonal length in inches",
				"name": "inch"
			},
			{
				"desc": "Pixels per inch (PPI)",
				"name": "ppi"
			},
			{
				"desc": "Year of manufacturing",
				"name": "manufacture-year"
			},
			{
				"desc": "Nth week of manufacturing in the year",
				"name": "manufacture-week"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			},
			{
				"desc": "Maximum refresh rate in Hz",
				"name": "refresh-rate"
			},
			{
				"desc": "True if the display is HDR compatible",
				"name": "hdr-compatible"
			}
		],
		"defaultOrder": 19,
		"fns": {
			"initOptions": "ffInitMonitorOptions",
			"destroyOptions": "ffDestroyMonitorOptions",
			"parseJsonObject": "ffParseMonitorJsonObject",
			"printModule": "ffPrintMonitor",
			"generateJsonResult": "ffGenerateMonitorJsonResult",
			"generateJsonConfig": "ffGenerateMonitorJsonConfig"
		},
		"dir": "monitor",
		"icon": "󰹑"
	},
	"Mouse": {
		"name": "Mouse",
		"description": "List connected mice",
		"displayName": {
			"en": "Mouse",
			"ar": "الفأرة",
			"cs": "Myš",
			"de": "Maus",
			"es": "Ratón",
			"fi": "Hiiri",
			"fr": "Souris",
			"gl": "Rato",
			"he": "עכבר",
			"id": "Tetikus",
			"it": "Mouse",
			"ja": "マウス",
			"ko": "마우스",
			"pl": "Mysz",
			"pt": "Mouse",
			"ru": "Мышь",
			"tr": "Fare",
			"uk": "Миша",
			"vi": "Chuột",
			"zh_CN": "鼠标",
			"zh_TW": "滑鼠"
		},
		"formatArgs": [
			{
				"desc": "Mouse name",
				"name": "name"
			},
			{
				"desc": "Mouse serial number",
				"name": "serial"
			}
		],
		"defaultOrder": 64,
		"fns": {
			"initOptions": "ffInitMouseOptions",
			"destroyOptions": "ffDestroyMouseOptions",
			"parseJsonObject": "ffParseMouseJsonObject",
			"printModule": "ffPrintMouse",
			"generateJsonResult": "ffGenerateMouseJsonResult",
			"generateJsonConfig": "ffGenerateMouseJsonConfig"
		},
		"dir": "mouse",
		"icon": "󰍽"
	},
	"NetIO": {
		"name": "NetIO",
		"description": "Print network I/O throughput",
		"displayName": {
			"en": "Network I/O",
			"ar": "إدخال/إخراج الشبكة",
			"cs": "Síťové I/O",
			"de": "Netzwerk I/O",
			"es": "E/S de la red",
			"fi": "Verkon I/O",
			"fr": "E/S réseau",
			"gl": "E/S da rede",
			"he": "קלט/פלט רשת",
			"id": "I/O Jaringan",
			"it": "I/O di rete",
			"ja": "ネットワークI/O",
			"ko": "네트워크 I/O",
			"pl": "I/O sieciowe",
			"pt": "E/S de rede",
			"ru": "Сетевой I/O",
			"tr": "Ağ G/Ç",
			"uk": "Мережа В/В",
			"vi": "Mạng I/O",
			"zh_CN": "网络 I/O",
			"zh_TW": "網路 I/O"
		},
		"formatArgs": [
			{
				"desc": "Size of data received [per second] (formatted)",
				"name": "rx-size"
			},
			{
				"desc": "Size of data sent [per second] (formatted)",
				"name": "tx-size"
			},
			{
				"desc": "Interface name *",
				"name": "ifname"
			},
			{
				"desc": "Is default route",
				"name": "is-default-route"
			},
			{
				"desc": "Size of data received [per second] (in bytes)",
				"name": "rx-bytes"
			},
			{
				"desc": "Size of data sent [per second] (in bytes)",
				"name": "tx-bytes"
			},
			{
				"desc": "Number of packets received [per second]",
				"name": "rx-packets"
			},
			{
				"desc": "Number of packets sent [per second]",
				"name": "tx-packets"
			},
			{
				"desc": "Number of errors received [per second]",
				"name": "rx-errors"
			},
			{
				"desc": "Number of errors sent [per second]",
				"name": "tx-errors"
			},
			{
				"desc": "Number of packets dropped when receiving [per second]",
				"name": "rx-drops"
			},
			{
				"desc": "Number of packets dropped when sending [per second]",
				"name": "tx-drops"
			}
		],
		"defaultOrder": 67,
		"fns": {
			"initOptions": "ffInitNetIOOptions",
			"destroyOptions": "ffDestroyNetIOOptions",
			"parseJsonObject": "ffParseNetIOJsonObject",
			"printModule": "ffPrintNetIO",
			"generateJsonResult": "ffGenerateNetIOJsonResult",
			"generateJsonConfig": "ffGenerateNetIOJsonConfig"
		},
		"dir": "netio",
		"icon": "󰾆"
	},
	"OpenCL": {
		"name": "OpenCL",
		"description": "Print the highest OpenCL version supported by the GPU",
		"displayName": {
			"en": "OpenCL",
			"ar": "OpenCL",
			"cs": "OpenCL",
			"de": "OpenCL",
			"es": "OpenCL",
			"fi": "OpenCL",
			"fr": "OpenCL",
			"gl": "OpenCL",
			"he": "OpenCL",
			"id": "OpenCL",
			"it": "OpenCL",
			"ja": "OpenCL",
			"ko": "OpenCL",
			"pl": "OpenCL",
			"pt": "OpenCL",
			"ru": "OpenCL",
			"tr": "OpenCL",
			"uk": "OpenCL",
			"vi": "OpenCL",
			"zh_CN": "OpenCL",
			"zh_TW": "OpenCL"
		},
		"formatArgs": [
			{
				"desc": "Platform version",
				"name": "version"
			},
			{
				"desc": "Platform name",
				"name": "name"
			},
			{
				"desc": "Platform vendor",
				"name": "vendor"
			}
		],
		"defaultOrder": 57,
		"fns": {
			"initOptions": "ffInitOpenCLOptions",
			"destroyOptions": "ffDestroyOpenCLOptions",
			"parseJsonObject": "ffParseOpenCLJsonObject",
			"printModule": "ffPrintOpenCL",
			"generateJsonResult": "ffGenerateOpenCLJsonResult",
			"generateJsonConfig": "ffGenerateOpenCLJsonConfig"
		},
		"dir": "opencl",
		"icon": ""
	},
	"OpenGL": {
		"name": "OpenGL",
		"description": "Print the highest OpenGL version supported by the GPU",
		"displayName": {
			"en": "OpenGL",
			"ar": "OpenGL",
			"cs": "OpenGL",
			"de": "OpenGL",
			"es": "OpenGL",
			"fi": "OpenGL",
			"fr": "OpenGL",
			"gl": "OpenGL",
			"he": "OpenGL",
			"id": "OpenGL",
			"it": "OpenGL",
			"ja": "OpenGL",
			"ko": "OpenGL",
			"pl": "OpenGL",
			"pt": "OpenGL",
			"ru": "OpenGL",
			"tr": "OpenGL",
			"uk": "OpenGL",
			"vi": "OpenGL",
			"zh_CN": "OpenGL",
			"zh_TW": "OpenGL"
		},
		"formatArgs": [
			{
				"desc": "OpenGL version",
				"name": "version"
			},
			{
				"desc": "OpenGL renderer",
				"name": "renderer"
			},
			{
				"desc": "OpenGL vendor",
				"name": "vendor"
			},
			{
				"desc": "OpenGL shading language version",
				"name": "slv"
			},
			{
				"desc": "OpenGL library used",
				"name": "library"
			}
		],
		"defaultOrder": 56,
		"fns": {
			"initOptions": "ffInitOpenGLOptions",
			"destroyOptions": "ffDestroyOpenGLOptions",
			"parseJsonObject": "ffParseOpenGLJsonObject",
			"printModule": "ffPrintOpenGL",
			"generateJsonResult": "ffGenerateOpenGLJsonResult",
			"generateJsonConfig": "ffGenerateOpenGLJsonConfig"
		},
		"dir": "opengl",
		"icon": ""
	},
	"OS": {
		"name": "OS",
		"description": "Print the OS or Linux distribution name and version",
		"displayName": {
			"en": "OS",
			"ar": "نظام التشغيل",
			"cs": "OS",
			"de": "Betriebssystem",
			"es": "Sistema operativo",
			"fi": "Käyttöjärjestelmä",
			"fr": "Système d'exploitation",
			"gl": "Sistema operativo",
			"he": "מערכת הפעלה",
			"id": "OS",
			"it": "Sistema operativo",
			"ja": "オペレーティングシステム",
			"ko": "운영 체제",
			"pl": "System operacyjny",
			"pt": "Sistema operacional",
			"ru": "Операционная система",
			"tr": "İşletim Sistemi",
			"uk": "ОС",
			"vi": "Hệ điều hành",
			"zh_CN": "操作系统",
			"zh_TW": "操作系統"
		},
		"formatArgs": [
			{
				"desc": "Name of the kernel *",
				"name": "sysname"
			},
			{
				"desc": "Name of the OS *",
				"name": "name"
			},
			{
				"desc": "Pretty name of the OS, if available",
				"name": "pretty-name"
			},
			{
				"desc": "ID of the OS",
				"name": "id"
			},
			{
				"desc": "ID like of the OS",
				"name": "id-like"
			},
			{
				"desc": "Variant of the OS",
				"name": "variant"
			},
			{
				"desc": "Variant ID of the OS",
				"name": "variant-id"
			},
			{
				"desc": "Version of the OS",
				"name": "version"
			},
			{
				"desc": "Version ID of the OS",
				"name": "version-id"
			},
			{
				"desc": "Version codename of the OS",
				"name": "codename"
			},
			{
				"desc": "Build ID of the OS",
				"name": "build-id"
			},
			{
				"desc": "Architecture of the OS",
				"name": "arch"
			},
			{
				"desc": "Release of the kernel",
				"name": "kernel-release"
			}
		],
		"defaultOrder": 3,
		"fns": {
			"initOptions": "ffInitOSOptions",
			"destroyOptions": "ffDestroyOSOptions",
			"parseJsonObject": "ffParseOSJsonObject",
			"printModule": "ffPrintOS",
			"generateJsonResult": "ffGenerateOSJsonResult",
			"generateJsonConfig": "ffGenerateOSJsonConfig"
		},
		"dir": "os",
		"icon": ""
	},
	"Packages": {
		"name": "Packages",
		"description": "List installed package managers and count of installed packages",
		"displayName": {
			"en": "Packages",
			"ar": "الحزم",
			"cs": "Balíčky",
			"de": "Pakete",
			"es": "Paquetes",
			"fi": "Ohjelmistopaketit",
			"fr": "Paquets",
			"gl": "Paquetes",
			"he": "חבילות",
			"id": "Paket",
			"it": "Pacchetti",
			"ja": "パッケージ",
			"ko": "패키지",
			"pl": "Pakiety",
			"pt": "Pacotes",
			"ru": "Пакеты",
			"tr": "Paketler",
			"uk": "Пакети",
			"vi": "Gói phần mềm",
			"zh_CN": "软件包",
			"zh_TW": "軟體包"
		},
		"formatArgs": [
			{
				"desc": "Number of am-system packages",
				"name": "am-system"
			},
			{
				"desc": "Number of am-user (aka appman) packages",
				"name": "am-user"
			},
			{
				"desc": "Number of appimage packages",
				"name": "appimage"
			},
			{
				"desc": "Number of apk packages",
				"name": "apk"
			},
			{
				"desc": "Number of brew packages",
				"name": "brew"
			},
			{
				"desc": "Number of brew-cask packages",
				"name": "brew-cask"
			},
			{
				"desc": "Number of cards packages",
				"name": "cards"
			},
			{
				"desc": "Number of choco packages",
				"name": "choco"
			},
			{
				"desc": "Number of crux packages",
				"name": "crux"
			},
			{
				"desc": "Number of dpkg packages",
				"name": "dpkg"
			},
			{
				"desc": "Number of emerge packages",
				"name": "emerge"
			},
			{
				"desc": "Number of eopkg packages",
				"name": "eopkg"
			},
			{
				"desc": "Number of flatpak-system app packages",
				"name": "flatpak-system"
			},
			{
				"desc": "Number of flatpak-user app packages",
				"name": "flatpak-user"
			},
			{
				"desc": "Number of guix-home packages",
				"name": "guix-home"
			},
			{
				"desc": "Number of guix-system packages",
				"name": "guix-system"
			},
			{
				"desc": "Number of guix-user packages",
				"name": "guix-user"
			},
			{
				"desc": "Number of hpkg-system packages",
				"name": "hpkg-system"
			},
			{
				"desc": "Number of hpkg-user packages",
				"name": "hpkg-user"
			},
			{
				"desc": "Number of install-release packages",
				"name": "install-release"
			},
			{
				"desc": "Number of kiss packages",
				"name": "kiss"
			},
			{
				"desc": "Number of linglong packages",
				"name": "linglong"
			},
			{
				"desc": "Number of lpkg packages",
				"name": "lpkg"
			},
			{
				"desc": "Number of lpkgbuild packages",
				"name": "lpkgbuild"
			},
			{
				"desc": "Number of macports packages",
				"name": "macports"
			},
			{
				"desc": "Number of mport packages",
				"name": "mport"
			},
			{
				"desc": "Number of moss packages",
				"name": "moss"
			},
			{
				"desc": "Number of nix-default packages",
				"name": "nix-default"
			},
			{
				"desc": "Number of nix-system packages",
				"name": "nix-system"
			},
			{
				"desc": "Number of nix-user packages",
				"name": "nix-user"
			},
			{
				"desc": "Number of opkg packages",
				"name": "opkg"
			},
			{
				"desc": "Number of pacman packages",
				"name": "pacman"
			},
			{
				"desc": "Pacman branch on manjaro",
				"name": "pacman-branch"
			},
			{
				"desc": "Number of pacstall packages",
				"name": "pacstall"
			},
			{
				"desc": "Number of paludis packages",
				"name": "paludis"
			},
			{
				"desc": "Number of pisi packages",
				"name": "pisi"
			},
			{
				"desc": "Number of pkg packages",
				"name": "pkg"
			},
			{
				"desc": "Number of pkgsrc packages",
				"name": "pkgsrc"
			},
			{
				"desc": "Number of pkgtool packages",
				"name": "pkgtool"
			},
			{
				"desc": "Number of porg packages",
				"name": "porg"
			},
			{
				"desc": "Number of rpm packages",
				"name": "rpm"
			},
			{
				"desc": "Number of rum overlay packages",
				"name": "rum"
			},
			{
				"desc": "Number of scoop-global packages",
				"name": "scoop-global"
			},
			{
				"desc": "Number of scoop-user packages",
				"name": "scoop-user"
			},
			{
				"desc": "Number of snap packages",
				"name": "snap"
			},
			{
				"desc": "Number of soar packages",
				"name": "soar"
			},
			{
				"desc": "Number of sorcery packages",
				"name": "sorcery"
			},
			{
				"desc": "Number of winget packages",
				"name": "winget"
			},
			{
				"desc": "Number of xbps packages",
				"name": "xbps"
			},
			{
				"desc": "Total number of all brew packages",
				"name": "brew-all"
			},
			{
				"desc": "Total number of all flatpak app packages",
				"name": "flatpak-all"
			},
			{
				"desc": "Total number of all guix packages",
				"name": "guix-all"
			},
			{
				"desc": "Total number of all hpkg packages",
				"name": "hpkg-all"
			},
			{
				"desc": "Total number of all nix packages",
				"name": "nix-all"
			},
			{
				"desc": "Number of all packages",
				"name": "all"
			}
		],
		"defaultOrder": 14,
		"fns": {
			"initOptions": "ffInitPackagesOptions",
			"destroyOptions": "ffDestroyPackagesOptions",
			"parseJsonObject": "ffParsePackagesJsonObject",
			"printModule": "ffPrintPackages",
			"generateJsonResult": "ffGeneratePackagesJsonResult",
			"generateJsonConfig": "ffGeneratePackagesJsonConfig"
		},
		"dir": "packages",
		"icon": "󰏖"
	},
	"PhysicalDisk": {
		"name": "PhysicalDisk",
		"description": "Print physical disk information",
		"displayName": {
			"en": "Physical Disk",
			"ar": "القرص الفعلي",
			"cs": "Fyzický disk",
			"de": "Physische Festplatte",
			"es": "Disco físico",
			"fi": "Fyysinen Levy",
			"fr": "Disque physique",
			"gl": "Disco físico",
			"he": "דיסק פיזי",
			"id": "Disk Fisik",
			"it": "Disco fisico",
			"ja": "物理ディスク",
			"ko": "물리 디스크",
			"pl": "Dysk fizyczny",
			"pt": "Disco físico",
			"ru": "Физический диск",
			"tr": "Fiziksel Disk",
			"uk": "Фізичний диск",
			"vi": "Ổ đĩa vật lý",
			"zh_CN": "物理磁盘",
			"zh_TW": "物理磁碟"
		},
		"formatArgs": [
			{
				"desc": "Device size (formatted)",
				"name": "size"
			},
			{
				"desc": "Device name *",
				"name": "name"
			},
			{
				"desc": "Device interconnect type",
				"name": "interconnect"
			},
			{
				"desc": "Device raw file path *",
				"name": "dev-path"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			},
			{
				"desc": "Device kind (SSD or HDD)",
				"name": "physical-type"
			},
			{
				"desc": "Device kind (Removable or Fixed)",
				"name": "removable-type"
			},
			{
				"desc": "Device kind (Read-only or Read-write)",
				"name": "readonly-type"
			},
			{
				"desc": "Product revision",
				"name": "revision"
			},
			{
				"desc": "Device temperature (formatted)",
				"name": "temperature"
			}
		],
		"defaultOrder": 69,
		"fns": {
			"initOptions": "ffInitPhysicalDiskOptions",
			"destroyOptions": "ffDestroyPhysicalDiskOptions",
			"parseJsonObject": "ffParsePhysicalDiskJsonObject",
			"printModule": "ffPrintPhysicalDisk",
			"generateJsonResult": "ffGeneratePhysicalDiskJsonResult",
			"generateJsonConfig": "ffGeneratePhysicalDiskJsonConfig"
		},
		"dir": "physicaldisk",
		"icon": "󰋊"
	},
	"PhysicalMemory": {
		"name": "PhysicalMemory",
		"description": "Print system physical memory devices",
		"displayName": {
			"en": "Physical Memory",
			"ar": "الذاكرة الفعلية",
			"cs": "Fyzická paměť",
			"de": "Physischer Speicher",
			"es": "Memoria física",
			"fi": "Fyysinen Muisti",
			"fr": "Mémoire physique",
			"gl": "Memoria física",
			"he": "זיכרון פיזי",
			"id": "Memori Fisik",
			"it": "Memoria fisica",
			"ja": "物理メモリ",
			"ko": "물리 메모리",
			"pl": "Pamięć fizyczna",
			"pt": "Memória física",
			"ru": "Физическая память",
			"tr": "Fiziksel Bellek",
			"uk": "Фізична пам'ять",
			"vi": "Bộ nhớ vật lý",
			"zh_CN": "物理内存",
			"zh_TW": "實體記憶體"
		},
		"formatArgs": [
			{
				"desc": "Size (in bytes)",
				"name": "bytes"
			},
			{
				"desc": "Size formatted",
				"name": "size"
			},
			{
				"desc": "Max speed (in MT/s)",
				"name": "max-speed"
			},
			{
				"desc": "Running speed (in MT/s)",
				"name": "running-speed"
			},
			{
				"desc": "Type (DDR4, DDR5, etc.)",
				"name": "type"
			},
			{
				"desc": "Form factor (SODIMM, DIMM, etc.)",
				"name": "form-factor"
			},
			{
				"desc": "Bank/Device Locator (BANK0/SIMM0, BANK0/SIMM1, etc.)",
				"name": "locator"
			},
			{
				"desc": "Vendor",
				"name": "vendor"
			},
			{
				"desc": "Serial number",
				"name": "serial"
			},
			{
				"desc": "Part number",
				"name": "part-number"
			},
			{
				"desc": "True if ECC enabled",
				"name": "is-ecc-enabled"
			},
			{
				"desc": "True if a memory module is installed in the slot",
				"name": "is-installed"
			}
		],
		"defaultOrder": 40,
		"fns": {
			"initOptions": "ffInitPhysicalMemoryOptions",
			"destroyOptions": "ffDestroyPhysicalMemoryOptions",
			"parseJsonObject": "ffParsePhysicalMemoryJsonObject",
			"printModule": "ffPrintPhysicalMemory",
			"generateJsonResult": "ffGeneratePhysicalMemoryJsonResult",
			"generateJsonConfig": "ffGeneratePhysicalMemoryJsonConfig"
		},
		"dir": "physicalmemory",
		"icon": "󰑭"
	},
	"Player": {
		"name": "Player",
		"description": "Print the music player name that is currently active",
		"displayName": {
			"en": "Media Player",
			"ar": "مشغل الوسائط",
			"cs": "Přehrávač médií",
			"de": "Medienplayer",
			"es": "Reproductor multimedia",
			"fi": "Mediasoitin",
			"fr": "Lecteur multimédia",
			"gl": "Reprodutor multimedia",
			"he": "נגן מדיה",
			"id": "Pemutar Media",
			"it": "Lettore multimediale",
			"ja": "メディアプレイヤー",
			"ko": "미디어 플레이어",
			"pl": "Odtwarzacz multimediów",
			"pt": "Reprodutor de mídia",
			"ru": "Медиаплеер",
			"tr": "Medya Oynatıcı",
			"uk": "Медіаплеєр",
			"vi": "Trình phát phương tiện",
			"zh_CN": "媒体播放器",
			"zh_TW": "媒體播放器"
		},
		"formatArgs": [
			{
				"desc": "Pretty player name",
				"name": "player"
			},
			{
				"desc": "Player name",
				"name": "name"
			},
			{
				"desc": "Player Identifier",
				"name": "id"
			},
			{
				"desc": "URL name",
				"name": "url"
			}
		],
		"defaultOrder": 47,
		"fns": {
			"initOptions": "ffInitPlayerOptions",
			"destroyOptions": "ffDestroyPlayerOptions",
			"parseJsonObject": "ffParsePlayerJsonObject",
			"printModule": "ffPrintPlayer",
			"generateJsonResult": "ffGeneratePlayerJsonResult",
			"generateJsonConfig": "ffGeneratePlayerJsonConfig"
		},
		"dir": "player",
		"icon": "󰥠"
	},
	"PowerAdapter": {
		"name": "PowerAdapter",
		"description": "Print power adapter name and charging watts",
		"displayName": {
			"en": "Power Adapter",
			"ar": "محول الطاقة",
			"cs": "Napájecí adaptér",
			"de": "Netzteil",
			"es": "Adaptador de corriente",
			"fi": "Virta-adapteri",
			"fr": "Adaptateur secteur",
			"gl": "Adaptador de corrente",
			"he": "מתאם מתח",
			"id": "Adaptor Daya",
			"it": "Alimentatore",
			"ja": "電源アダプター",
			"ko": "전원 어댑터",
			"pl": "Zasilacz",
			"pt": "Fonte de alimentação",
			"ru": "Адаптер питания",
			"tr": "Güç Adaptörü",
			"uk": "Блок живлення",
			"vi": "Bộ chuyển đổi nguồn",
			"zh_CN": "电源适配器",
			"zh_TW": "電源轉接器"
		},
		"formatArgs": [
			{
				"desc": "Power adapter watts",
				"name": "watts"
			},
			{
				"desc": "Power adapter name",
				"name": "name"
			},
			{
				"desc": "Power adapter manufacturer",
				"name": "manufacturer"
			},
			{
				"desc": "Power adapter model name",
				"name": "model-name"
			},
			{
				"desc": "Power adapter description",
				"name": "description"
			},
			{
				"desc": "Power adapter serial number",
				"name": "serial"
			}
		],
		"defaultOrder": 46,
		"fns": {
			"initOptions": "ffInitPowerAdapterOptions",
			"destroyOptions": "ffDestroyPowerAdapterOptions",
			"parseJsonObject": "ffParsePowerAdapterJsonObject",
			"printModule": "ffPrintPowerAdapter",
			"generateJsonResult": "ffGeneratePowerAdapterJsonResult",
			"generateJsonConfig": "ffGeneratePowerAdapterJsonConfig"
		},
		"dir": "poweradapter",
		"icon": "󰚥"
	},
	"Processes": {
		"name": "Processes",
		"description": "Print number of running processes and threads",
		"displayName": {
			"en": "Processes",
			"ar": "العمليات",
			"cs": "Procesy",
			"de": "Prozesse",
			"es": "Procesos",
			"fi": "Prosessit",
			"fr": "Processus",
			"gl": "Procesos",
			"he": "תהליכים",
			"id": "Proses",
			"it": "Processi",
			"ja": "プロセス",
			"ko": "프로세스",
			"pl": "Procesy",
			"pt": "Processos",
			"ru": "Процессы",
			"tr": "Süreçler",
			"uk": "Процеси",
			"vi": "Tiến trình",
			"zh_CN": "进程数",
			"zh_TW": "進程數"
		},
		"formatArgs": [
			{
				"desc": "Process count",
				"name": "result"
			},
			{
				"desc": "Thread count",
				"name": "threads"
			}
		],
		"defaultOrder": 13,
		"fns": {
			"initOptions": "ffInitProcessesOptions",
			"destroyOptions": "ffDestroyProcessesOptions",
			"parseJsonObject": "ffParseProcessesJsonObject",
			"printModule": "ffPrintProcesses",
			"generateJsonResult": "ffGenerateProcessesJsonResult",
			"generateJsonConfig": "ffGenerateProcessesJsonConfig"
		},
		"dir": "processes",
		"icon": ""
	},
	"PublicIP": {
		"name": "PublicIp",
		"description": "Print your public IP address and related information",
		"displayName": {
			"en": "Public IP",
			"ar": "عنوان IP العام",
			"cs": "Veřejná IP",
			"de": "Öffentliche IP",
			"es": "IP pública",
			"fi": "Julkinen IP",
			"fr": "IP publique",
			"gl": "IP pública",
			"he": "IP ציבורי",
			"id": "IP Publik",
			"it": "IP pubblica",
			"ja": "パブリックIP",
			"ko": "공용 IP",
			"pl": "Publiczne IP",
			"pt": "IP público",
			"ru": "Внешний IP",
			"tr": "Genel IP",
			"uk": "Публічна IP",
			"vi": "IP công khai",
			"zh_CN": "公网 IP",
			"zh_TW": "公網 IP"
		},
		"formatArgs": [
			{
				"desc": "Public IP address",
				"name": "ip"
			},
			{
				"desc": "Location",
				"name": "location"
			}
		],
		"defaultOrder": 49,
		"fns": {
			"initOptions": "ffInitPublicIpOptions",
			"destroyOptions": "ffDestroyPublicIpOptions",
			"parseJsonObject": "ffParsePublicIpJsonObject",
			"printModule": "ffPrintPublicIp",
			"generateJsonResult": "ffGeneratePublicIpJsonResult",
			"generateJsonConfig": "ffGeneratePublicIpJsonConfig"
		},
		"dir": "publicip",
		"icon": "󰩠"
	},
	"Separator": {
		"name": "Separator",
		"description": "Print a separator line",
		"displayName": {
			"en": "Separator",
			"ar": "الفاصل",
			"cs": "Oddělovač",
			"de": "Trennlinie",
			"es": "Separador",
			"fi": "Erotin",
			"fr": "Séparateur",
			"gl": "Separador",
			"he": "מפריד",
			"id": "Pemisah",
			"it": "Separatore",
			"ja": "セパレーター",
			"ko": "구분선",
			"pl": "Separator",
			"pt": "Separador",
			"ru": "Разделитель",
			"tr": "Ayraç",
			"uk": "Роздільник",
			"vi": "Dấu phân cách",
			"zh_CN": "分隔线",
			"zh_TW": "分隔線"
		},
		"formatArgs": [],
		"defaultOrder": 2,
		"fns": {
			"initOptions": "ffInitSeparatorOptions",
			"destroyOptions": "ffDestroySeparatorOptions",
			"parseJsonObject": "ffParseSeparatorJsonObject",
			"printModule": "ffPrintSeparator",
			"generateJsonResult": null,
			"generateJsonConfig": "ffGenerateSeparatorJsonConfig"
		},
		"dir": "separator",
		"icon": null
	},
	"Shell": {
		"name": "Shell",
		"description": "Print the current shell name and version",
		"displayName": {
			"en": "Shell",
			"ar": "الصدفة",
			"cs": "Shell",
			"de": "Shell",
			"es": "Shell",
			"fi": "Komentotulkki",
			"fr": "Shell",
			"gl": "Shell",
			"he": "מעטפת",
			"id": "Shell",
			"it": "Shell",
			"ja": "シェル",
			"ko": "셸",
			"pl": "Powłoka",
			"pt": "Shell",
			"ru": "Оболочка",
			"tr": "Kabuk",
			"uk": "Оболонка",
			"vi": "Shell",
			"zh_CN": "命令行解释器",
			"zh_TW": "命令列直譯器"
		},
		"formatArgs": [
			{
				"desc": "Shell process name",
				"name": "process-name"
			},
			{
				"desc": "The first argument of the command line when running the shell",
				"name": "exe"
			},
			{
				"desc": "Shell base name of arg0",
				"name": "exe-name"
			},
			{
				"desc": "Shell version",
				"name": "version"
			},
			{
				"desc": "Shell pid",
				"name": "pid"
			},
			{
				"desc": "Shell pretty name",
				"name": "pretty-name"
			},
			{
				"desc": "Shell full exe path",
				"name": "exe-path"
			},
			{
				"desc": "Shell tty used",
				"name": "tty"
			}
		],
		"defaultOrder": 15,
		"fns": {
			"initOptions": "ffInitShellOptions",
			"destroyOptions": "ffDestroyShellOptions",
			"parseJsonObject": "ffParseShellJsonObject",
			"printModule": "ffPrintShell",
			"generateJsonResult": "ffGenerateShellJsonResult",
			"generateJsonConfig": "ffGenerateShellJsonConfig"
		},
		"dir": "shell",
		"icon": ""
	},
	"Sound": {
		"name": "Sound",
		"description": "Print sound devices, volume levels, etc",
		"displayName": {
			"en": "Sound",
			"ar": "الصوت",
			"cs": "Zvuk",
			"de": "Sound",
			"es": "Sonido",
			"fi": "Ääni",
			"fr": "Son",
			"gl": "Son",
			"he": "קול",
			"id": "Suara",
			"it": "Audio",
			"ja": "サウンド",
			"ko": "사운드",
			"pl": "Dźwięk",
			"pt": "Som",
			"ru": "Звук",
			"tr": "Ses",
			"uk": "Звук",
			"vi": "Âm thanh",
			"zh_CN": "声音",
			"zh_TW": "聲音"
		},
		"formatArgs": [
			{
				"desc": "Is main sound device",
				"name": "is-main"
			},
			{
				"desc": "Is active sound device",
				"name": "is-active"
			},
			{
				"desc": "Device name",
				"name": "name"
			},
			{
				"desc": "Volume (in percentage num)",
				"name": "volume-percentage"
			},
			{
				"desc": "Identifier",
				"name": "identifier"
			},
			{
				"desc": "Volume (in percentage bar)",
				"name": "volume-percentage-bar"
			},
			{
				"desc": "Platform API used",
				"name": "platform-api"
			}
		],
		"defaultOrder": 61,
		"fns": {
			"initOptions": "ffInitSoundOptions",
			"destroyOptions": "ffDestroySoundOptions",
			"parseJsonObject": "ffParseSoundJsonObject",
			"printModule": "ffPrintSound",
			"generateJsonResult": "ffGenerateSoundJsonResult",
			"generateJsonConfig": "ffGenerateSoundJsonConfig"
		},
		"dir": "sound",
		"icon": ""
	},
	"Swap": {
		"name": "Swap",
		"description": "Print swap (paging file) space usage",
		"displayName": {
			"en": "Swap",
			"ar": "الذاكرة التبادلية",
			"cs": "Odkládací prostor",
			"de": "Swap",
			"es": "Swap",
			"fi": "Swap",
			"fr": "Swap",
			"gl": "Swap",
			"he": "זיכרון החלפה",
			"id": "Swap",
			"it": "Swap",
			"ja": "スワップ",
			"ko": "스왑",
			"pl": "Swap",
			"pt": "Swap",
			"ru": "Подкачка",
			"tr": "Takas",
			"uk": "Своп",
			"vi": "Swap",
			"zh_CN": "交换空间",
			"zh_TW": "交換空間"
		},
		"formatArgs": [
			{
				"desc": "Used size",
				"name": "used"
			},
			{
				"desc": "Total size",
				"name": "total"
			},
			{
				"desc": "Percentage used (num)",
				"name": "percentage"
			},
			{
				"desc": "Percentage used (bar)",
				"name": "percentage-bar"
			},
			{
				"desc": "Name *",
				"name": "name"
			}
		],
		"defaultOrder": 41,
		"fns": {
			"initOptions": "ffInitSwapOptions",
			"destroyOptions": "ffDestroySwapOptions",
			"parseJsonObject": "ffParseSwapJsonObject",
			"printModule": "ffPrintSwap",
			"generateJsonResult": "ffGenerateSwapJsonResult",
			"generateJsonConfig": "ffGenerateSwapJsonConfig"
		},
		"dir": "swap",
		"icon": "󰓡"
	},
	"Terminal": {
		"name": "Terminal",
		"description": "Print the current terminal name and version",
		"displayName": {
			"en": "Terminal",
			"ar": "الطرفية",
			"cs": "Terminál",
			"de": "Terminal",
			"es": "Terminal",
			"fi": "Terminaali",
			"fr": "Terminal",
			"gl": "Terminal",
			"he": "טרמינל",
			"id": "Terminal",
			"it": "Terminale",
			"ja": "ターミナル",
			"ko": "터미널",
			"pl": "Terminal",
			"pt": "Terminal",
			"ru": "Терминал",
			"tr": "Terminal",
			"uk": "Термінал",
			"vi": "Terminal",
			"zh_CN": "终端",
			"zh_TW": "終端機"
		},
		"formatArgs": [
			{
				"desc": "Terminal process name",
				"name": "process-name"
			},
			{
				"desc": "The first argument of the command line when running the terminal",
				"name": "exe"
			},
			{
				"desc": "Terminal base name of arg0",
				"name": "exe-name"
			},
			{
				"desc": "Terminal pid",
				"name": "pid"
			},
			{
				"desc": "Terminal pretty name",
				"name": "pretty-name"
			},
			{
				"desc": "Terminal version",
				"name": "version"
			},
			{
				"desc": "Terminal full exe path",
				"name": "exe-path"
			},
			{
				"desc": "Terminal tty / pts used",
				"name": "tty"
			}
		],
		"defaultOrder": 29,
		"fns": {
			"initOptions": "ffInitTerminalOptions",
			"destroyOptions": "ffDestroyTerminalOptions",
			"parseJsonObject": "ffParseTerminalJsonObject",
			"printModule": "ffPrintTerminal",
			"generateJsonResult": "ffGenerateTerminalJsonResult",
			"generateJsonConfig": "ffGenerateTerminalJsonConfig"
		},
		"dir": "terminal",
		"icon": ""
	},
	"TerminalFont": {
		"name": "TerminalFont",
		"description": "Print the font name and size used by the current terminal",
		"displayName": {
			"en": "Terminal Font",
			"ar": "خط الطرفية",
			"cs": "Písmo terminálu",
			"de": "Terminalschriftart",
			"es": "Fuente del terminal",
			"fi": "Terminaalin Fontti",
			"fr": "Police du terminal",
			"gl": "Fonte do terminal",
			"he": "גופן טרמינל",
			"id": "Font Terminal",
			"it": "Carattere del terminale",
			"ja": "ターミナルフォント",
			"ko": "터미널 글꼴",
			"pl": "Czcionka terminala",
			"pt": "Fonte do terminal",
			"ru": "Шрифт терминала",
			"tr": "Terminal Yazı Tipi",
			"uk": "Шрифт терміналу",
			"vi": "Phông chữ Terminal",
			"zh_CN": "终端字体",
			"zh_TW": "終端機字型"
		},
		"formatArgs": [
			{
				"desc": "Terminal font combined",
				"name": "combined"
			},
			{
				"desc": "Terminal font name",
				"name": "name"
			},
			{
				"desc": "Terminal font size",
				"name": "size"
			},
			{
				"desc": "Terminal font styles",
				"name": "styles"
			}
		],
		"defaultOrder": 30,
		"fns": {
			"initOptions": "ffInitTerminalFontOptions",
			"destroyOptions": "ffDestroyTerminalFontOptions",
			"parseJsonObject": "ffParseTerminalFontJsonObject",
			"printModule": "ffPrintTerminalFont",
			"generateJsonResult": "ffGenerateTerminalFontJsonResult",
			"generateJsonConfig": "ffGenerateTerminalFontJsonConfig"
		},
		"dir": "terminalfont",
		"icon": ""
	},
	"TerminalSize": {
		"name": "TerminalSize",
		"description": "Print the current terminal size",
		"displayName": {
			"en": "Terminal Size",
			"ar": "حجم الطرفية",
			"cs": "Velikost terminálu",
			"de": "Terminalgröße",
			"es": "Tamaño del terminal",
			"fi": "Terminaalin Koko",
			"fr": "Taille du terminal",
			"gl": "Tamaño do terminal",
			"he": "גודל טרמינל",
			"id": "Ukuran Terminal",
			"it": "Dimensioni terminale",
			"ja": "ターミナルサイズ",
			"ko": "터미널 크기",
			"pl": "Rozmiar terminala",
			"pt": "Tamanho do terminal",
			"ru": "Размер терминала",
			"tr": "Terminal Boyutu",
			"uk": "Розмір терміналу",
			"vi": "Kích thước Terminal",
			"zh_CN": "终端大小",
			"zh_TW": "終端機大小"
		},
		"formatArgs": [
			{
				"desc": "Terminal rows",
				"name": "rows"
			},
			{
				"desc": "Terminal columns",
				"name": "columns"
			},
			{
				"desc": "Terminal width (in pixels)",
				"name": "width"
			},
			{
				"desc": "Terminal height (in pixels)",
				"name": "height"
			}
		],
		"defaultOrder": 31,
		"fns": {
			"initOptions": "ffInitTerminalSizeOptions",
			"destroyOptions": "ffDestroyTerminalSizeOptions",
			"parseJsonObject": "ffParseTerminalSizeJsonObject",
			"printModule": "ffPrintTerminalSize",
			"generateJsonResult": "ffGenerateTerminalSizeJsonResult",
			"generateJsonConfig": "ffGenerateTerminalSizeJsonConfig"
		},
		"dir": "terminalsize",
		"icon": "󰲎"
	},
	"TerminalTheme": {
		"name": "TerminalTheme",
		"description": "Print the current terminal theme (foreground and background colors)",
		"displayName": {
			"en": "Terminal Theme",
			"ar": "سمة الطرفية",
			"cs": "Motiv terminálu",
			"de": "Terminalthema",
			"es": "Tema del terminal",
			"fi": "Terminaalin Teema",
			"fr": "Thème du terminal",
			"gl": "Tema do terminal",
			"he": "ערכת נושא של טרמינל",
			"id": "Tema Terminal",
			"it": "Tema del terminale",
			"ja": "ターミナルテーマ",
			"ko": "터미널 테마",
			"pl": "Motyw terminala",
			"pt": "Tema do terminal",
			"ru": "Тема терминала",
			"tr": "Terminal Teması",
			"uk": "Тема терміналу",
			"vi": "Chủ đề Terminal",
			"zh_CN": "终端主题",
			"zh_TW": "終端機主題"
		},
		"formatArgs": [
			{
				"desc": "Terminal foreground color",
				"name": "fg-color"
			},
			{
				"desc": "Terminal foreground type (Dark / Light)",
				"name": "fg-type"
			},
			{
				"desc": "Terminal background color",
				"name": "bg-color"
			},
			{
				"desc": "Terminal background type (Dark / Light)",
				"name": "bg-type"
			}
		],
		"defaultOrder": 32,
		"fns": {
			"initOptions": "ffInitTerminalThemeOptions",
			"destroyOptions": "ffDestroyTerminalThemeOptions",
			"parseJsonObject": "ffParseTerminalThemeJsonObject",
			"printModule": "ffPrintTerminalTheme",
			"generateJsonResult": "ffGenerateTerminalThemeJsonResult",
			"generateJsonConfig": "ffGenerateTerminalThemeJsonConfig"
		},
		"dir": "terminaltheme",
		"icon": "󰔎"
	},
	"Theme": {
		"name": "Theme",
		"description": "Print the current desktop environment theme",
		"displayName": {
			"en": "Theme",
			"ar": "السمة",
			"cs": "Motiv",
			"de": "Thema",
			"es": "Tema",
			"fi": "Teema",
			"fr": "Thème",
			"gl": "Tema",
			"he": "ערכת נושא",
			"id": "Tema",
			"it": "Tema",
			"ja": "テーマ",
			"ko": "테마",
			"pl": "Motyw",
			"pt": "Tema",
			"ru": "Тема",
			"tr": "Tema",
			"uk": "Тема",
			"vi": "Chủ đề",
			"zh_CN": "主题",
			"zh_TW": "主題"
		},
		"formatArgs": [
			{
				"desc": "Theme part 1",
				"name": "theme1"
			},
			{
				"desc": "Theme part 2",
				"name": "theme2"
			}
		],
		"defaultOrder": 24,
		"fns": {
			"initOptions": "ffInitThemeOptions",
			"destroyOptions": "ffDestroyThemeOptions",
			"parseJsonObject": "ffParseThemeJsonObject",
			"printModule": "ffPrintTheme",
			"generateJsonResult": "ffGenerateThemeJsonResult",
			"generateJsonConfig": "ffGenerateThemeJsonConfig"
		},
		"dir": "theme",
		"icon": "󰉼"
	},
	"Title": {
		"name": "Title",
		"description": "Print the title, including your username and hostname",
		"displayName": {
			"en": "Title",
			"ar": "العنوان",
			"cs": "Titulek",
			"de": "Titel",
			"es": "Título",
			"fi": "Otsikko",
			"fr": "Titre",
			"gl": "Título",
			"he": "כותרת",
			"id": "Judul",
			"it": "Titolo",
			"ja": "タイトル",
			"ko": "제목",
			"pl": "Tytuł",
			"pt": "Título",
			"ru": "Заголовок",
			"tr": "Başlık",
			"uk": "Заголовок",
			"vi": "Tiêu đề",
			"zh_CN": "标题",
			"zh_TW": "標題"
		},
		"formatArgs": [
			{
				"desc": "User name",
				"name": "user-name"
			},
			{
				"desc": "Host name",
				"name": "host-name"
			},
			{
				"desc": "Home directory",
				"name": "home-dir"
			},
			{
				"desc": "Executable path of current process",
				"name": "exe-path"
			},
			{
				"desc": "User's default shell",
				"name": "user-shell"
			},
			{
				"desc": "User name (colored)",
				"name": "user-name-colored"
			},
			{
				"desc": "@ symbol (colored)",
				"name": "at-symbol-colored"
			},
			{
				"desc": "Host name (colored)",
				"name": "host-name-colored"
			},
			{
				"desc": "Full user name",
				"name": "full-user-name"
			},
			{
				"desc": "UID (*nix) / SID (Windows)",
				"name": "user-id"
			},
			{
				"desc": "PID of current process",
				"name": "pid"
			},
			{
				"desc": "CWD with home dir replaced by `~`",
				"name": "cwd"
			}
		],
		"defaultOrder": 1,
		"fns": {
			"initOptions": "ffInitTitleOptions",
			"destroyOptions": "ffDestroyTitleOptions",
			"parseJsonObject": "ffParseTitleJsonObject",
			"printModule": "ffPrintTitle",
			"generateJsonResult": "ffGenerateTitleJsonResult",
			"generateJsonConfig": "ffGenerateTitleJsonConfig"
		},
		"dir": "title",
		"icon": ""
	},
	"Top": {
		"name": "Top",
		"description": "Print processes with the highest CPU, memory or disk I/O usage",
		"displayName": {
			"en": "Top Processes",
			"ar": "أعلى العمليات",
			"cs": "Nejvytíženější procesy",
			"de": "Top-Prozesse",
			"es": "Procesos principales",
			"fi": "Raskaimmat Prosessit",
			"fr": "Processus principaux",
			"gl": "Procesos principais",
			"he": "התהליכים המובילים",
			"id": "Proses teratas",
			"it": "Processi principali",
			"ja": "上位プロセス",
			"ko": "상위 프로세스",
			"pl": "Najaktywniejsze procesy",
			"pt": "Processos principais",
			"ru": "Топ процессов",
			"tr": "En Yoğun Süreçler",
			"uk": "Найактивніші процеси",
			"vi": "Tiến trình hàng đầu",
			"zh_CN": "进程排行",
			"zh_TW": "進程排行"
		},
		"formatArgs": [
			{
				"desc": "Process name",
				"name": "name"
			},
			{
				"desc": "Process ID",
				"name": "pid"
			},
			{
				"desc": "CPU usage",
				"name": "cpu"
			},
			{
				"desc": "Memory usage (RSS) in bytes",
				"name": "mem"
			},
			{
				"desc": "Disk read bytes per second (0 if unsupported)",
				"name": "disk-read"
			},
			{
				"desc": "Disk write bytes per second (0 if unsupported)",
				"name": "disk-write"
			},
			{
				"desc": "Number of threads",
				"name": "threads"
			},
			{
				"desc": "CPU usage percentage",
				"name": "cpu-percentage"
			},
			{
				"desc": "Memory usage (RSS) formatted",
				"name": "mem-formatted"
			},
			{
				"desc": "Disk read formatted",
				"name": "disk-read-formatted"
			},
			{
				"desc": "Disk write formatted",
				"name": "disk-write-formatted"
			}
		],
		"defaultOrder": 37,
		"fns": {
			"initOptions": "ffInitTopOptions",
			"destroyOptions": "ffDestroyTopOptions",
			"parseJsonObject": "ffParseTopJsonObject",
			"printModule": "ffPrintTop",
			"generateJsonResult": "ffGenerateTopJsonResult",
			"generateJsonConfig": "ffGenerateTopJsonConfig"
		},
		"dir": "top",
		"icon": "󰍛"
	},
	"TPM": {
		"name": "TPM",
		"description": "Print information about the Trusted Platform Module (TPM) security device",
		"displayName": {
			"en": "TPM",
			"ar": "TPM",
			"cs": "TPM",
			"de": "TPM",
			"es": "TPM",
			"fi": "TPM",
			"fr": "TPM",
			"gl": "TPM",
			"he": "TPM",
			"id": "TPM",
			"it": "TPM",
			"ja": "TPM",
			"ko": "TPM",
			"pl": "TPM",
			"pt": "TPM",
			"ru": "TPM",
			"tr": "TPM",
			"uk": "TPM",
			"vi": "TPM",
			"zh_CN": "TPM",
			"zh_TW": "TPM"
		},
		"formatArgs": [
			{
				"desc": "TPM device version",
				"name": "version"
			},
			{
				"desc": "TPM general description",
				"name": "description"
			}
		],
		"defaultOrder": 70,
		"fns": {
			"initOptions": "ffInitTPMOptions",
			"destroyOptions": "ffDestroyTPMOptions",
			"parseJsonObject": "ffParseTPMJsonObject",
			"printModule": "ffPrintTPM",
			"generateJsonResult": "ffGenerateTPMJsonResult",
			"generateJsonConfig": "ffGenerateTPMJsonConfig"
		},
		"dir": "tpm",
		"icon": ""
	},
	"Uptime": {
		"name": "Uptime",
		"description": "Print how long the system has been running",
		"displayName": {
			"en": "Uptime",
			"ar": "مدة التشغيل",
			"cs": "Doba běhu",
			"de": "Betriebszeit",
			"es": "Tiempo de actividad",
			"fi": "Käynnissäoloaika",
			"fr": "Temps de fonctionnement",
			"gl": "Tempo de actividade",
			"he": "זמן פעילות",
			"id": "Waktu Aktif",
			"it": "Tempo di attività",
			"ja": "稼働時間",
			"ko": "업타임",
			"pl": "Czas pracy",
			"pt": "Tempo de atividade",
			"ru": "Время работы",
			"tr": "Çalışma Süresi",
			"uk": "Час роботи",
			"vi": "Thời gian hoạt động",
			"zh_CN": "运行时间",
			"zh_TW": "運行時間"
		},
		"formatArgs": [
			{
				"desc": "Days after boot",
				"name": "days"
			},
			{
				"desc": "Hours after boot",
				"name": "hours"
			},
			{
				"desc": "Minutes after boot",
				"name": "minutes"
			},
			{
				"desc": "Seconds after boot",
				"name": "seconds"
			},
			{
				"desc": "Milliseconds after boot",
				"name": "milliseconds"
			},
			{
				"desc": "Boot time in local timezone",
				"name": "boot-time"
			},
			{
				"desc": "Years integer after boot",
				"name": "years"
			},
			{
				"desc": "Days of year after boot",
				"name": "days-of-year"
			},
			{
				"desc": "Years fraction after boot",
				"name": "years-fraction"
			},
			{
				"desc": "Formatted uptime",
				"name": "formatted"
			}
		],
		"defaultOrder": 11,
		"fns": {
			"initOptions": "ffInitUptimeOptions",
			"destroyOptions": "ffDestroyUptimeOptions",
			"parseJsonObject": "ffParseUptimeJsonObject",
			"printModule": "ffPrintUptime",
			"generateJsonResult": "ffGenerateUptimeJsonResult",
			"generateJsonConfig": "ffGenerateUptimeJsonConfig"
		},
		"dir": "uptime",
		"icon": ""
	},
	"Users": {
		"name": "Users",
		"description": "Print users who are currently logged in",
		"displayName": {
			"en": "Users",
			"ar": "المستخدمون",
			"cs": "Uživatelé",
			"de": "Benutzer",
			"es": "Usuarios",
			"fi": "Käyttäjät",
			"fr": "Utilisateurs",
			"gl": "Usuarios",
			"he": "משתמשים",
			"id": "Pengguna",
			"it": "Utenti",
			"ja": "ユーザー",
			"ko": "사용자",
			"pl": "Użytkownicy",
			"pt": "Usuários",
			"ru": "Пользователи",
			"tr": "Kullanıcılar",
			"uk": "Користувачі",
			"vi": "Người dùng",
			"zh_CN": "用户",
			"zh_TW": "使用者"
		},
		"formatArgs": [
			{
				"desc": "User name",
				"name": "name"
			},
			{
				"desc": "Host name",
				"name": "host-name"
			},
			{
				"desc": "Session name",
				"name": "session-name"
			},
			{
				"desc": "Client IP",
				"name": "client-ip"
			},
			{
				"desc": "Login Time in local timezone",
				"name": "login-time"
			},
			{
				"desc": "Days after login",
				"name": "days"
			},
			{
				"desc": "Hours after login",
				"name": "hours"
			},
			{
				"desc": "Minutes after login",
				"name": "minutes"
			},
			{
				"desc": "Seconds after login",
				"name": "seconds"
			},
			{
				"desc": "Milliseconds after login",
				"name": "milliseconds"
			},
			{
				"desc": "Years integer after login",
				"name": "years"
			},
			{
				"desc": "Days of year after login",
				"name": "days-of-year"
			},
			{
				"desc": "Years fraction after login",
				"name": "years-fraction"
			}
		],
		"defaultOrder": 58,
		"fns": {
			"initOptions": "ffInitUsersOptions",
			"destroyOptions": "ffDestroyUsersOptions",
			"parseJsonObject": "ffParseUsersJsonObject",
			"printModule": "ffPrintUsers",
			"generateJsonResult": "ffGenerateUsersJsonResult",
			"generateJsonConfig": "ffGenerateUsersJsonConfig"
		},
		"dir": "users",
		"icon": ""
	},
	"Version": {
		"name": "Version",
		"description": "Print the Fastfetch version and build information",
		"displayName": {
			"en": "Version",
			"ar": "الإصدار",
			"cs": "Verze",
			"de": "Version",
			"es": "Versión",
			"fi": "Versio",
			"fr": "Version",
			"gl": "Versión",
			"he": "גרסה",
			"id": "Versi",
			"it": "Versione",
			"ja": "バージョン",
			"ko": "버전",
			"pl": "Wersja",
			"pt": "Versão",
			"ru": "Версия",
			"tr": "Sürüm",
			"uk": "Версія",
			"vi": "Phiên bản",
			"zh_CN": "版本",
			"zh_TW": "版本"
		},
		"formatArgs": [
			{
				"desc": "Project name",
				"name": "project-name"
			},
			{
				"desc": "Version",
				"name": "version"
			},
			{
				"desc": "Version tweak",
				"name": "version-tweak"
			},
			{
				"desc": "Build type (debug or release)",
				"name": "build-type"
			},
			{
				"desc": "System name",
				"name": "sysname"
			},
			{
				"desc": "Architecture",
				"name": "arch"
			},
			{
				"desc": "CMake build type when compiling (Debug, Release, RelWithDebInfo, MinSizeRel)",
				"name": "cmake-built-type"
			},
			{
				"desc": "Date time when compiling",
				"name": "compile-time"
			},
			{
				"desc": "Compiler used when compiling",
				"name": "compiler"
			},
			{
				"desc": "Libc used when compiling",
				"name": "libc"
			}
		],
		"defaultOrder": 71,
		"fns": {
			"initOptions": "ffInitVersionOptions",
			"destroyOptions": "ffDestroyVersionOptions",
			"parseJsonObject": "ffParseVersionJsonObject",
			"printModule": "ffPrintVersion",
			"generateJsonResult": "ffGenerateVersionJsonResult",
			"generateJsonConfig": "ffGenerateVersionJsonConfig"
		},
		"dir": "version",
		"icon": ""
	},
	"Vulkan": {
		"name": "Vulkan",
		"description": "Print the highest Vulkan version supported by the GPU",
		"displayName": {
			"en": "Vulkan",
			"ar": "Vulkan",
			"cs": "Vulkan",
			"de": "Vulkan",
			"es": "Vulkan",
			"fi": "Vulkan",
			"fr": "Vulkan",
			"gl": "Vulkan",
			"he": "Vulkan",
			"id": "Vulkan",
			"it": "Vulkan",
			"ja": "Vulkan",
			"ko": "Vulkan",
			"pl": "Vulkan",
			"pt": "Vulkan",
			"ru": "Vulkan",
			"tr": "Vulkan",
			"uk": "Vulkan",
			"vi": "Vulkan",
			"zh_CN": "Vulkan",
			"zh_TW": "Vulkan"
		},
		"formatArgs": [
			{
				"desc": "Driver name",
				"name": "driver"
			},
			{
				"desc": "API version",
				"name": "api-version"
			},
			{
				"desc": "Conformance version",
				"name": "conformance-version"
			},
			{
				"desc": "Instance version",
				"name": "instance-version"
			}
		],
		"defaultOrder": 55,
		"fns": {
			"initOptions": "ffInitVulkanOptions",
			"destroyOptions": "ffDestroyVulkanOptions",
			"parseJsonObject": "ffParseVulkanJsonObject",
			"printModule": "ffPrintVulkan",
			"generateJsonResult": "ffGenerateVulkanJsonResult",
			"generateJsonConfig": "ffGenerateVulkanJsonConfig"
		},
		"dir": "vulkan",
		"icon": ""
	},
	"Wallpaper": {
		"name": "Wallpaper",
		"description": "Print the file path of the current wallpaper",
		"displayName": {
			"en": "Wallpaper",
			"ar": "الخلفية",
			"cs": "Tapeta",
			"de": "Hintergrundbild",
			"es": "Fondo de pantalla",
			"fi": "Taustakuva",
			"fr": "Fond d'écran",
			"gl": "Fondo de escritorio",
			"he": "טפט",
			"id": "Wallpaper",
			"it": "Sfondo",
			"ja": "壁紙",
			"ko": "배경화면",
			"pl": "Tapeta",
			"pt": "Papel de parede",
			"ru": "Обои",
			"tr": "Duvar Kağıdı",
			"uk": "Шпалери",
			"vi": "Hình nền",
			"zh_CN": "壁纸",
			"zh_TW": "桌布"
		},
		"formatArgs": [
			{
				"desc": "File name",
				"name": "file-name"
			},
			{
				"desc": "Full path",
				"name": "full-path"
			}
		],
		"defaultOrder": 28,
		"fns": {
			"initOptions": "ffInitWallpaperOptions",
			"destroyOptions": "ffDestroyWallpaperOptions",
			"parseJsonObject": "ffParseWallpaperJsonObject",
			"printModule": "ffPrintWallpaper",
			"generateJsonResult": "ffGenerateWallpaperJsonResult",
			"generateJsonConfig": "ffGenerateWallpaperJsonConfig"
		},
		"dir": "wallpaper",
		"icon": "󰸉"
	},
	"Weather": {
		"name": "Weather",
		"description": "Print weather information",
		"displayName": {
			"en": "Weather",
			"ar": "الطقس",
			"cs": "Počasí",
			"de": "Wetter",
			"es": "Tiempo",
			"fi": "Sää",
			"fr": "Météo",
			"gl": "Tempo",
			"he": "מזג אוויר",
			"id": "Cuaca",
			"it": "Meteo",
			"ja": "天気",
			"ko": "날씨",
			"pl": "Pogoda",
			"pt": "Clima",
			"ru": "Погода",
			"tr": "Hava Durumu",
			"uk": "Погода",
			"vi": "Thời tiết",
			"zh_CN": "天气",
			"zh_TW": "天氣"
		},
		"formatArgs": [
			{
				"desc": "Weather result",
				"name": "result"
			}
		],
		"defaultOrder": 66,
		"fns": {
			"initOptions": "ffInitWeatherOptions",
			"destroyOptions": "ffDestroyWeatherOptions",
			"parseJsonObject": "ffParseWeatherJsonObject",
			"printModule": "ffPrintWeather",
			"generateJsonResult": "ffGenerateWeatherJsonResult",
			"generateJsonConfig": "ffGenerateWeatherJsonConfig"
		},
		"dir": "weather",
		"icon": "󰖙"
	},
	"Wifi": {
		"name": "Wifi",
		"description": "Print connected Wi-Fi info (SSID, connection and security protocol)",
		"displayName": {
			"en": "Wi-Fi",
			"ar": "واي فاي",
			"cs": "Wi-Fi",
			"de": "WLAN",
			"es": "Wi-Fi",
			"fi": "Wi-Fi",
			"fr": "Wi-Fi",
			"gl": "Wi-Fi",
			"he": "Wi-Fi",
			"id": "Wi-Fi",
			"it": "Wi-Fi",
			"ja": "Wi-Fi",
			"ko": "와이파이",
			"pl": "Wi-Fi",
			"pt": "Wi-Fi",
			"ru": "Wi-Fi",
			"tr": "Wi-Fi",
			"uk": "Wi-Fi",
			"vi": "Wi-Fi",
			"zh_CN": "无线网络",
			"zh_TW": "無線網路"
		},
		"formatArgs": [
			{
				"desc": "Interface description",
				"name": "inf-desc"
			},
			{
				"desc": "Interface status",
				"name": "inf-status"
			},
			{
				"desc": "Connection status",
				"name": "status"
			},
			{
				"desc": "Connection SSID",
				"name": "ssid"
			},
			{
				"desc": "Connection BSSID",
				"name": "bssid"
			},
			{
				"desc": "Connection protocol",
				"name": "protocol"
			},
			{
				"desc": "Connection signal quality (percentage num)",
				"name": "signal-quality"
			},
			{
				"desc": "Connection RX rate",
				"name": "rx-rate"
			},
			{
				"desc": "Connection TX rate",
				"name": "tx-rate"
			},
			{
				"desc": "Connection Security algorithm",
				"name": "security"
			},
			{
				"desc": "Connection signal quality (percentage bar)",
				"name": "signal-quality-bar"
			},
			{
				"desc": "Connection channel number",
				"name": "channel"
			},
			{
				"desc": "Connection channel width in MHz",
				"name": "channel-width"
			},
			{
				"desc": "Connection channel band in GHz",
				"name": "band"
			}
		],
		"defaultOrder": 52,
		"fns": {
			"initOptions": "ffInitWifiOptions",
			"destroyOptions": "ffDestroyWifiOptions",
			"parseJsonObject": "ffParseWifiJsonObject",
			"printModule": "ffPrintWifi",
			"generateJsonResult": "ffGenerateWifiJsonResult",
			"generateJsonConfig": "ffGenerateWifiJsonConfig"
		},
		"dir": "wifi",
		"icon": ""
	},
	"WM": {
		"name": "WM",
		"description": "Print the window manager name and version",
		"displayName": {
			"en": "Window Manager",
			"ar": "مدير النوافذ",
			"cs": "Správce oken",
			"de": "Fenstermanager",
			"es": "Gestor de ventanas",
			"fi": "Ikkunointijärjestelmä",
			"fr": "Gestionnaire de fenêtres",
			"gl": "Xestor de xanelas",
			"he": "מנהל חלונות",
			"id": "Manajer Jendela",
			"it": "Gestore finestre",
			"ja": "ウィンドウマネージャー",
			"ko": "윈도우 관리자",
			"pl": "Menedżer okien",
			"pt": "Gerenciador de janelas",
			"ru": "Менеджер окон",
			"tr": "Pencere Yöneticisi",
			"uk": "Менеджер вікон",
			"vi": "Trình quản lý cửa sổ",
			"zh_CN": "窗口管理器",
			"zh_TW": "視窗管理員"
		},
		"formatArgs": [
			{
				"desc": "WM process name",
				"name": "process-name"
			},
			{
				"desc": "WM pretty name",
				"name": "pretty-name"
			},
			{
				"desc": "WM protocol name",
				"name": "protocol-name"
			},
			{
				"desc": "WM plugin name",
				"name": "plugin-name"
			},
			{
				"desc": "WM version",
				"name": "version"
			}
		],
		"defaultOrder": 22,
		"fns": {
			"initOptions": "ffInitWMOptions",
			"destroyOptions": "ffDestroyWMOptions",
			"parseJsonObject": "ffParseWMJsonObject",
			"printModule": "ffPrintWM",
			"generateJsonResult": "ffGenerateWMJsonResult",
			"generateJsonConfig": "ffGenerateWMJsonConfig"
		},
		"dir": "wm",
		"icon": ""
	},
	"WMTheme": {
		"name": "WMTheme",
		"description": "Print the current window manager theme",
		"displayName": {
			"en": "WM Theme",
			"ar": "سمة مدير النوافذ",
			"cs": "Motiv správce oken",
			"de": "Fenstermanager-Thema",
			"es": "Tema del gestor de ventanas",
			"fi": "Ikkunointijärjestelmän Teema",
			"fr": "Thème du gestionnaire de fenêtres",
			"gl": "Tema do xestor de xanelas",
			"he": "ערכת נושא של מנהל חלונות",
			"id": "Tema Manajer Jendela",
			"it": "Tema del gestore finestre",
			"ja": "ウィンドウマネージャのテーマ",
			"ko": "윈도우 관리자 테마",
			"pl": "Motyw menedżera okien",
			"pt": "Tema do gerenciador de janelas",
			"ru": "Тема менеджера окон",
			"tr": "WM Teması",
			"uk": "Тема менеджера вікон",
			"vi": "Chủ đề trình quản lý cửa sổ",
			"zh_CN": "窗口管理器主题",
			"zh_TW": "視窗管理員主題"
		},
		"formatArgs": [
			{
				"desc": "WM theme",
				"name": "result"
			}
		],
		"defaultOrder": 23,
		"fns": {
			"initOptions": "ffInitWMThemeOptions",
			"destroyOptions": "ffDestroyWMThemeOptions",
			"parseJsonObject": "ffParseWMThemeJsonObject",
			"printModule": "ffPrintWMTheme",
			"generateJsonResult": "ffGenerateWMThemeJsonResult",
			"generateJsonConfig": "ffGenerateWMThemeJsonConfig"
		},
		"dir": "wmtheme",
		"icon": "󰓸"
	},
	"Zpool": {
		"name": "Zpool",
		"description": "Print ZFS storage pools",
		"displayName": {
			"en": "Zpool",
			"ar": "Zpool",
			"cs": "Zpool",
			"de": "Zpool",
			"es": "Zpool",
			"fi": "Zpool",
			"fr": "Zpool",
			"gl": "Zpool",
			"he": "Zpool",
			"id": "Zpool",
			"it": "Zpool",
			"ja": "Zpool",
			"ko": "Zpool",
			"pl": "Zpool",
			"pt": "Zpool",
			"ru": "Zpool",
			"tr": "Zpool",
			"uk": "Zpool",
			"vi": "Zpool",
			"zh_CN": "Zpool",
			"zh_TW": "Zpool"
		},
		"formatArgs": [
			{
				"desc": "Zpool name *",
				"name": "name"
			},
			{
				"desc": "Zpool guid *",
				"name": "guid"
			},
			{
				"desc": "Zpool state",
				"name": "state"
			},
			{
				"desc": "Size used",
				"name": "size-used"
			},
			{
				"desc": "Size allocated",
				"name": "size-allocated"
			},
			{
				"desc": "Size total",
				"name": "size-total"
			},
			{
				"desc": "Size used percentage num",
				"name": "used-percentage"
			},
			{
				"desc": "Size allocated percentage num",
				"name": "allocated-percentage"
			},
			{
				"desc": "Fragmentation percentage num",
				"name": "frag-percentage"
			},
			{
				"desc": "Size used percentage bar",
				"name": "used-percentage-bar"
			},
			{
				"desc": "Size allocated percentage bar",
				"name": "allocated-percentage-bar"
			},
			{
				"desc": "Fragmentation percentage bar",
				"name": "frag-percentage-bar"
			},
			{
				"desc": "Is read-only",
				"name": "is-readonly"
			}
		],
		"defaultOrder": 44,
		"fns": {
			"initOptions": "ffInitZpoolOptions",
			"destroyOptions": "ffDestroyZpoolOptions",
			"parseJsonObject": "ffParseZpoolJsonObject",
			"printModule": "ffPrintZpool",
			"generateJsonResult": "ffGenerateZpoolJsonResult",
			"generateJsonConfig": "ffGenerateZpoolJsonConfig"
		},
		"dir": "zpool",
		"icon": "󱑛"
	}
};
export const ffModuleOrder: Record<string, readonly string[]> = {"A":[],"B":["Battery","Bios","Bluetooth","BluetoothRadio","Board","Bootmgr","Break","Brightness","Btrfs"],"C":["Camera","Chassis","Codec","Command","Colors","CPU","CPUCache","CPUUsage","Cursor","Custom"],"D":["DateTime","DE","Display","Disk","DiskIO","DNS"],"E":["Editor"],"F":["Font"],"G":["Gamepad","GPU"],"H":["Host"],"I":["Icons","InitSystem"],"J":[],"K":["Kernel","Keyboard"],"L":["LM","Loadavg","Locale","LocalIP","Logo"],"M":["Media","Memory","Monitor","Mouse"],"N":["NetIO"],"O":["OpenCL","OpenGL","OS"],"P":["Packages","PhysicalDisk","PhysicalMemory","Player","PowerAdapter","Processes","PublicIP"],"Q":[],"R":[],"S":["Separator","Shell","Sound","Swap"],"T":["Terminal","TerminalFont","TerminalSize","TerminalTheme","Title","Top","Theme","TPM"],"U":["Uptime","Users"],"V":["Version","Vulkan"],"W":["Wallpaper","Weather","WM","Wifi","WMTheme"],"X":[],"Y":[],"Z":["Zpool"]};
