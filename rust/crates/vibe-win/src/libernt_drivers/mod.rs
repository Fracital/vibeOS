#![forbid(unsafe_code)]

//! Wave 207: Clean-room NT10 modern drivers ported from LiberNT
//! (`https://github.com/LiberNT/LiberNT`), `#![no_std]`-compatible (`core` +
//! `alloc`), `#![forbid(unsafe_code)]`, and `wasm32-unknown-unknown` clean.
//!
//! Submodules:
//! - [`dxgkrnl_wddm`]: WDDM 3.0 VidPn, VidMm GPU VA allocator/residency, and
//!   VidSch command queues, monitored fences, and `dxgk_ddi_present` VSync flips.
//! - [`usbxhci`]: USB 3.0 xHCI Host Controller with Command/Event/Transfer TRB
//!   rings, cycle-bit wraparound, DCBAA, Slot/Endpoint state machine, and HID /
//!   Mass Storage descriptor enumeration.
//! - [`stornvme`]: NVMe Controller with Admin/IO Submission & Completion queues,
//!   phase tags, doorbells, `IdentifyController`, `IdentifyNamespace`, `Read`,
//!   `Write`, and `Flush` over an in-memory block namespace.
//! - [`fltmgr`]: Filesystem Minifilter Manager (`fltmgr.sys`) with numeric
//!   altitude ordering, `FLT_PREOP_SUCCESS_WITH_CALLBACK` / `FLT_PREOP_COMPLETE`,
//!   and per-instance / per-stream contexts.
//! - [`acpi_pci`]: ACPI namespace (`\_SB`, `\_SB.PCI0`, `_HID`, `_UID`, `_STA`,
//!   `_CRS`) and PCIe ECAM configuration space, BAR sizing/allocation, and
//!   MSI/MSI-X vector routing.

extern crate alloc;

pub mod acpi_pci;
pub mod dxgkrnl_wddm;
pub mod fltmgr;
pub mod stornvme;
pub mod usbxhci;

pub use acpi_pci::{
    ACPI_STA_DEFAULT_ACTIVE, ACPI_STA_ENABLED, ACPI_STA_FUNCTIONING, ACPI_STA_PRESENT,
    ACPI_STA_SHOW_IN_UI, AcpiNamespace, AcpiNode, AcpiObjectType, AcpiPciError,
    AcpiResourceDescriptor, AcpiValue, DEFAULT_ECAM_BASE, InterruptDelivery, MsiConfig,
    MsixConfig, MsixTableEntry, PCI_CAP_ID_MSI, PCI_CAP_ID_MSIX, PCI_CMD_BUS_MASTER,
    PCI_CMD_INTX_DISABLE, PCI_CMD_IO_SPACE, PCI_CMD_MEM_SPACE, PCI_REG_BAR0, PCI_REG_CAP_PTR,
    PCI_REG_CLASS_REV, PCI_REG_COMMAND, PCI_REG_DEVICE_ID, PCI_REG_HEADER_TYPE, PCI_REG_STATUS,
    PCI_REG_VENDOR_ID, PciBar, PciBarKind, PciBdf, PciDeviceConfig, PcieEcamController,
};
pub use dxgkrnl_wddm::{
    AllocationResidency, AllocationSegment, CommandSubmission, D3DDDI_FLIPINTERVAL_IMMEDIATE,
    D3DDDI_FLIPINTERVAL_ONE, D3DDDI_FLIPINTERVAL_TWO, DXGI_FORMAT_B8G8R8A8_UNORM,
    DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R10G10B10A2_UNORM, DXGI_FORMAT_R16G16B16A16_FLOAT,
    DxgkError, DxgkWddmAdapter, GpuAllocation, GpuContext, GpuEngineNode, GpuVaRange,
    MonitoredFence, PresentRequest, VidMmManager, VidPnContentType, VidPnPath, VidPnRotation,
    VidPnScaling, VidPnSource, VidPnSourceMode, VidPnTarget, VidPnTargetMode, VidPnTopology,
    VideoOutputTechnology, WDDM_VERSION_3_0,
};
pub use fltmgr::{
    Altitude, FilterManager, FilterRegistration, FltCallbackData, FltContext, FltContextStore,
    FltContextType, FltError, FltPostopCallbackStatus, FltPreopCallbackStatus, IrpMajorFunction,
    PostOpCallback, PreOpCallback, STATUS_ACCESS_DENIED, STATUS_OBJECT_NAME_NOT_FOUND,
    STATUS_SUCCESS,
};
pub use stornvme::{
    ADMIN_OP_CREATE_IO_CQ, ADMIN_OP_CREATE_IO_SQ, ADMIN_OP_DELETE_IO_CQ, ADMIN_OP_DELETE_IO_SQ,
    ADMIN_OP_IDENTIFY, IDENTIFY_CNS_CONTROLLER, IDENTIFY_CNS_NAMESPACE, NVME_SC_INVALID_FIELD,
    NVME_SC_INVALID_NS, NVME_SC_INVALID_OPCODE, NVME_SC_LBA_OUT_OF_RANGE, NVME_SC_SUCCESS,
    NVM_OP_FLUSH, NVM_OP_READ, NVM_OP_WRITE, NvmeCompletionEntry, NvmeCompletionQueue,
    NvmeController, NvmeError, NvmeIdentifyController, NvmeIdentifyNamespace, NvmeNamespace,
    NvmeSubmissionEntry, NvmeSubmissionQueue,
};
pub use usbxhci::{
    AttachedUsbDevice, COMP_CODE_CONTEXT_STATE_ERROR, COMP_CODE_ENDPOINT_NOT_ENABLED,
    COMP_CODE_NO_SLOTS_AVAILABLE, COMP_CODE_SLOT_NOT_ENABLED, COMP_CODE_SUCCESS,
    COMP_CODE_TRB_ERROR, DeviceContext, EndpointContext, EndpointState, EndpointType,
    EnumeratedUsbDevice, SlotState, TRB_TYPE_ADDRESS_DEVICE_CMD, TRB_TYPE_COMMAND_COMPLETION_EVENT,
    TRB_TYPE_CONFIGURE_ENDPOINT_CMD, TRB_TYPE_DATA_STAGE, TRB_TYPE_DISABLE_SLOT_CMD,
    TRB_TYPE_ENABLE_SLOT_CMD, TRB_TYPE_LINK, TRB_TYPE_NOOP, TRB_TYPE_NOOP_CMD, TRB_TYPE_NORMAL,
    TRB_TYPE_PORT_STATUS_CHANGE_EVENT, TRB_TYPE_RESET_ENDPOINT_CMD, TRB_TYPE_SETUP_STAGE,
    TRB_TYPE_STATUS_STAGE, TRB_TYPE_TRANSFER_EVENT, Trb, TrbRing, USB_CLASS_HID,
    USB_CLASS_MASS_STORAGE, USB_DESC_TYPE_CONFIGURATION, USB_DESC_TYPE_DEVICE,
    USB_DESC_TYPE_ENDPOINT, USB_DESC_TYPE_INTERFACE, UsbDeviceDescriptor, UsbEndpointDescriptor,
    UsbInterfaceDescriptor, UsbSpeed, XhciController, XhciError,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::format;
    use alloc::vec;

    #[test]
    fn dxgkrnl_wddm_vidpn_vidmm_vidsch_present_end_to_end() {
        let mut adapter = DxgkWddmAdapter::new("LiberNT WDDM 3.0 Virtual GPU", 64 * 1024 * 1024);
        assert_eq!(adapter.wddm_version, WDDM_VERSION_3_0);

        // 1. VidPn sources, targets, modes, and topology validation.
        adapter.vidpn.add_source(
            0,
            vec![
                VidPnSourceMode::new(1, 1920, 1080, DXGI_FORMAT_B8G8R8A8_UNORM),
                VidPnSourceMode::new(2, 2560, 1440, DXGI_FORMAT_R10G10B10A2_UNORM),
            ],
        );
        adapter.vidpn.add_source(
            1,
            vec![VidPnSourceMode::new(
                1,
                1920,
                1080,
                DXGI_FORMAT_B8G8R8A8_UNORM,
            )],
        );
        adapter.vidpn.add_target(
            10,
            VideoOutputTechnology::DisplayPortExternal,
            true,
            vec![VidPnTargetMode::new(1, 1920, 1080, 60)],
        );

        adapter
            .vidpn
            .add_path(VidPnPath {
                source_id: 0,
                target_id: 10,
                scaling: VidPnScaling::Identity,
                rotation: VidPnRotation::Identity,
                content_type: VidPnContentType::Graphics,
            })
            .unwrap();

        // Duplicate target mapping from a different source must fail.
        let conflict = adapter.vidpn.add_path(VidPnPath {
            source_id: 1,
            target_id: 10,
            scaling: VidPnScaling::Identity,
            rotation: VidPnRotation::Identity,
            content_type: VidPnContentType::Graphics,
        });
        assert_eq!(
            conflict,
            Err(DxgkError::TopologyConflict {
                source_id: 1,
                target_id: 10
            })
        );

        // Mismatched Identity mode dimensions must fail validation.
        adapter.vidpn.pin_source_mode(0, 2).unwrap();
        adapter.vidpn.pin_target_mode(10, 1).unwrap();
        assert_eq!(adapter.vidpn.validate(), Err(DxgkError::ModeNotSupported));

        // Pin matching 1920x1080 mode and commit topology.
        adapter.vidpn.pin_source_mode(0, 1).unwrap();
        adapter.vidpn.commit().unwrap();
        assert!(adapter.vidpn.committed);

        // 2. VidMm allocations, GPU VA mapping, eviction, and residency restore.
        let front_buf = adapter
            .vidmm
            .create_allocation("FrontBuffer", 8 * 1024 * 1024, 65536, AllocationSegment::LocalVram)
            .unwrap();
        let back_buf = adapter
            .vidmm
            .create_allocation("BackBuffer", 8 * 1024 * 1024, 65536, AllocationSegment::LocalVram)
            .unwrap();
        let front_va = adapter.vidmm.map_gpu_va(front_buf, None).unwrap();
        let back_va = adapter.vidmm.map_gpu_va(back_buf, None).unwrap();
        assert_ne!(front_va, back_va);
        assert_eq!(adapter.vidmm.vram_used_bytes, 16 * 1024 * 1024);

        adapter.vidmm.evict(back_buf).unwrap();
        assert_eq!(adapter.vidmm.vram_used_bytes, 8 * 1024 * 1024);
        assert_eq!(
            adapter.vidmm.allocations[&back_buf].residency,
            AllocationResidency::Evicted
        );

        let ctx3d = adapter.create_context(GpuEngineNode::Engine3D, 0);
        let fence = adapter.create_fence(0);

        // Submitting a command referencing an evicted allocation fails.
        assert_eq!(
            adapter.submit_command(ctx3d, back_va, 256, vec![back_buf], Some((fence, 1))),
            Err(DxgkError::AllocationEvicted(back_buf))
        );

        // Make resident again, submit GPU command, and synchronize via monitored fence.
        let restored_va = adapter.vidmm.make_resident(back_buf).unwrap();
        assert_eq!(restored_va, back_va);
        assert_eq!(adapter.vidmm.vram_used_bytes, 16 * 1024 * 1024);

        let sub_id = adapter
            .submit_command(ctx3d, back_va, 512, vec![front_buf, back_buf], Some((fence, 1)))
            .unwrap();
        assert_eq!(sub_id, 1);
        assert_eq!(adapter.wait_fence(fence, 1).unwrap(), 1);
        assert_eq!(adapter.contexts[&ctx3d].completed_count, 1);

        // 3. dxgk_ddi_present swapchain flip queue + VSync counter.
        let present_id = adapter
            .dxgk_ddi_present(0, back_buf, D3DDDI_FLIPINTERVAL_ONE, Some(fence), 2)
            .unwrap();
        assert_eq!(adapter.flip_queue.len(), 1);
        assert_eq!(adapter.vidpn.sources[&0].primary_allocation, None);

        let retired = adapter.on_vsync_interrupt();
        assert_eq!(retired, vec![present_id]);
        assert_eq!(adapter.vsync_counter, 1);
        assert_eq!(adapter.vidpn.sources[&0].primary_allocation, Some(back_buf));
        assert_eq!(adapter.fences[&fence].current_value, 2);
    }

    #[test]
    fn usbxhci_rings_dcbaa_slot_machine_and_enumeration() {
        // Verify TRB ring wraparound and cycle bit toggling across multiple laps.
        let mut ring = TrbRing::new(0x1000, 4);
        for i in 0..10u64 {
            ring.enqueue(Trb::new(TRB_TYPE_NOOP, i, 0, 0)).unwrap();
            let (_, popped) = ring.dequeue().unwrap();
            assert_eq!(popped.parameter, i);
        }
        assert!(ring.wrap_count >= 2);
        assert_eq!(ring.producer_cycle, ring.consumer_cycle);

        // Full xHCI controller bring-up with USB 3.0 HID keyboard + Mass Storage drive.
        let mut xhci = XhciController::new(16, 4);
        xhci.start();
        xhci.attach_device(1, AttachedUsbDevice::usb3_hid_keyboard(0x046D, 0xC31C))
            .unwrap();
        xhci.attach_device(2, AttachedUsbDevice::usb3_mass_storage(0x0781, 0x5581))
            .unwrap();

        let hid = xhci.enumerate_device(1).unwrap();
        assert_eq!(hid.slot_id, 1);
        assert_eq!(hid.usb_address, 1);
        assert_eq!(hid.speed, UsbSpeed::Super);
        assert_eq!(hid.primary_interface_class, USB_CLASS_HID);
        assert_eq!(hid.configured_endpoints, vec![3]); // EP1 IN -> DCI 3
        assert_ne!(xhci.dcbaa[hid.slot_id as usize], 0);
        assert_eq!(xhci.slots[&hid.slot_id].state, SlotState::Configured);

        let msc = xhci.enumerate_device(2).unwrap();
        assert_eq!(msc.slot_id, 2);
        assert_eq!(msc.usb_address, 2);
        assert_eq!(msc.primary_interface_class, USB_CLASS_MASS_STORAGE);
        assert_eq!(msc.configured_endpoints, vec![3, 4]); // EP1 IN (3), EP2 OUT (4)
        assert_ne!(xhci.dcbaa[msc.slot_id as usize], 0);
        assert_eq!(xhci.slots[&msc.slot_id].state, SlotState::Configured);

        // Verify Device Descriptor binary format on enumerated HID slot.
        let desc = xhci
            .get_descriptor(hid.slot_id, USB_DESC_TYPE_DEVICE, 0)
            .unwrap();
        assert_eq!(desc.len(), 18);
        assert_eq!(desc[0], 18);
        assert_eq!(desc[1], USB_DESC_TYPE_DEVICE);
        assert_eq!(u16::from_le_bytes([desc[2], desc[3]]), 0x0300);
        assert_eq!(u16::from_le_bytes([desc[8], desc[9]]), 0x046D);
    }

    #[test]
    fn stornvme_queues_phase_tags_identify_rw_flush() {
        let mut nvme = NvmeController::new("LIBERNT-NVME-001", "LiberNT Virtual NVMe");
        nvme.attach_namespace(1, 1024, 512);
        nvme.enable();

        // Admin IdentifyController and IdentifyNamespace.
        let (ctrl_id, ctrl_raw) = nvme.identify_controller().unwrap();
        assert_eq!(ctrl_raw.len(), 4096);
        assert_eq!(ctrl_id.model_number, "LiberNT Virtual NVMe");
        assert_eq!(u16::from_le_bytes([ctrl_raw[0], ctrl_raw[1]]), ctrl_id.vid);

        let (ns_id, ns_raw) = nvme.identify_namespace(1).unwrap();
        assert_eq!(ns_raw.len(), 4096);
        assert_eq!(ns_id.nsze, 1024);
        assert_eq!(ns_id.lba_size, 512);
        assert_eq!(ns_raw[130], 9); // log2(512) = 9

        // Create I/O queue pair with small depth (4) to exercise completion phase-tag wraparound.
        nvme.create_io_queue_pair(1, 4).unwrap();

        // Execute 6 writes + reads + flush across queue wraps.
        for lba in 0..6u64 {
            let pattern = vec![(0xA0 + lba) as u8; 512];
            nvme.write_blocks(1, 1, lba, &pattern).unwrap();
            let read_back = nvme.read_blocks(1, 1, lba, 1).unwrap();
            assert_eq!(read_back, pattern);
        }

        assert!(nvme.io_cqs[&1].wrap_count >= 2);
        assert_eq!(nvme.namespaces[&1].dirty_blocks.len(), 6);

        nvme.flush(1, 1).unwrap();
        assert!(nvme.namespaces[&1].dirty_blocks.is_empty());
        assert_eq!(nvme.namespaces[&1].flush_count, 1);

        // Reading beyond namespace capacity returns NVME_SC_LBA_OUT_OF_RANGE.
        let oob = nvme.read_blocks(1, 1, 1024, 1);
        assert!(matches!(
            oob,
            Err(NvmeError::CommandFailed {
                status_code: NVME_SC_LBA_OUT_OF_RANGE,
                ..
            })
        ));
    }

    #[test]
    fn fltmgr_altitude_order_complete_short_circuit_and_contexts() {
        let mut mgr = FilterManager::new();

        // Register three filters out of altitude order, including numeric vs lexicographic trap ("40000" < "320000").
        let low_id = mgr
            .flt_register_filter(
                FilterRegistration::new("QuotaFilter", "40000")
                    .with_pre_op(IrpMajorFunction::Create, |data, fid, ctx| {
                        data.trace.push("pre:QuotaFilter(40000)".into());
                        let tag = ctx
                            .get_stream_context(fid, data.stream_id)
                            .map(|b| b.to_vec());
                        (FltPreopCallbackStatus::SuccessWithCallback, tag)
                    })
                    .with_post_op(IrpMajorFunction::Create, |data, _fid, comp_ctx, _ctx| {
                        let has_tag = comp_ctx.is_some();
                        data.trace
                            .push(format!("post:QuotaFilter(40000):ctx={}", has_tag));
                        FltPostopCallbackStatus::FinishedProcessing
                    }),
            )
            .unwrap();

        let high_id = mgr
            .flt_register_filter(
                FilterRegistration::new("AvScanner", "328010.5")
                    .with_pre_op(IrpMajorFunction::Create, |data, fid, ctx| {
                        data.trace.push("pre:AvScanner(328010.5)".into());
                        let inst = ctx.get_instance_context(fid, &data.volume).is_some();
                        if data.file_path.ends_with("eicar.com") {
                            data.io_status = STATUS_ACCESS_DENIED;
                            return (FltPreopCallbackStatus::Complete, None);
                        }
                        let token = if inst { Some(b"scanned".to_vec()) } else { None };
                        (FltPreopCallbackStatus::SuccessWithCallback, token)
                    })
                    .with_post_op(IrpMajorFunction::Create, |data, _fid, comp_ctx, _ctx| {
                        data.trace
                            .push(format!("post:AvScanner(328010.5):ctx={}", comp_ctx.is_some()));
                        FltPostopCallbackStatus::FinishedProcessing
                    }),
            )
            .unwrap();

        let mid_id = mgr
            .flt_register_filter(
                FilterRegistration::new("EncryptFilter", "145000")
                    .with_pre_op(IrpMajorFunction::Create, |data, _fid, _ctx| {
                        data.trace.push("pre:EncryptFilter(145000)".into());
                        (FltPreopCallbackStatus::SuccessWithCallback, None)
                    })
                    .with_post_op(IrpMajorFunction::Create, |data, _fid, _comp, _ctx| {
                        data.trace.push("post:EncryptFilter(145000)".into());
                        FltPostopCallbackStatus::FinishedProcessing
                    }),
            )
            .unwrap();

        mgr.flt_start_filtering(low_id).unwrap();
        mgr.flt_start_filtering(mid_id).unwrap();
        mgr.flt_start_filtering(high_id).unwrap();

        mgr.set_instance_context(high_id, "C:", b"av-vol-c".to_vec())
            .unwrap();
        mgr.set_stream_context(low_id, 42, b"stream-42".to_vec())
            .unwrap();

        // Normal I/O: high->mid->low pre-op, filesystem reached, low->mid->high post-op.
        let mut ok_io = FltCallbackData::new(IrpMajorFunction::Create, "C:", "\\notes.txt", 42);
        let status = mgr.dispatch_io(&mut ok_io);
        assert_eq!(status, STATUS_SUCCESS);
        assert!(ok_io.reached_filesystem);
        assert_eq!(
            ok_io.trace,
            vec![
                "pre:AvScanner(328010.5)",
                "pre:EncryptFilter(145000)",
                "pre:QuotaFilter(40000)",
                "post:QuotaFilter(40000):ctx=true",
                "post:EncryptFilter(145000)",
                "post:AvScanner(328010.5):ctx=true",
            ]
        );

        // Blocked I/O: AvScanner returns FLT_PREOP_COMPLETE, short-circuiting lower filters and FS.
        let mut blocked_io =
            FltCallbackData::new(IrpMajorFunction::Create, "C:", "\\eicar.com", 99);
        let status = mgr.dispatch_io(&mut blocked_io);
        assert_eq!(status, STATUS_ACCESS_DENIED);
        assert!(!blocked_io.reached_filesystem);
        assert_eq!(blocked_io.trace, vec!["pre:AvScanner(328010.5)"]);

        // Unregister cleans up filter and its contexts.
        mgr.flt_unregister_filter(high_id).unwrap();
        assert!(mgr.get_instance_context(high_id, "C:").is_none());
        assert_eq!(mgr.active_filter_order().len(), 2);
    }

    #[test]
    fn acpi_namespace_and_pcie_ecam_bar_msi_msix() {
        // 1. ACPI namespace tree verification.
        let mut acpi = AcpiNamespace::new_standard_pc();
        assert_eq!(acpi.eval_hid("\\_SB.PCI0"), Some("PNP0A08"));
        assert_eq!(acpi.eval_uid("\\_SB.PCI0"), Some(0));
        assert_eq!(acpi.eval_sta("\\_SB.PCI0"), Some(ACPI_STA_DEFAULT_ACTIVE));
        assert!(acpi.eval_crs("\\_SB.PCI0").unwrap().len() >= 3);

        let gfx_path = acpi
            .add_device(
                "\\_SB.PCI0",
                "GFX0",
                "PNP0900",
                1,
                ACPI_STA_DEFAULT_ACTIVE,
                vec![AcpiResourceDescriptor::Memory64Range {
                    base: 0xF100_0000,
                    length: 0x0100_0000,
                    cacheable: true,
                }],
            )
            .unwrap();
        assert_eq!(gfx_path, "\\_SB.PCI0.GFX0");
        let present = acpi.enumerate_present_devices();
        assert!(present.contains(&"\\_SB.PCI0".into()));
        assert!(present.contains(&"\\_SB.PCI0.XHCI".into()));
        assert!(present.contains(&"\\_SB.PCI0.NVME".into()));
        assert!(present.contains(&"\\_SB.PCI0.GFX0".into()));

        // 2. PCIe ECAM configuration space, BAR sizing/allocation, and MSI/MSI-X routing.
        let mut pci = PcieEcamController::new(DEFAULT_ECAM_BASE);
        let nvme_bdf = PciBdf::new(0, 4, 0);
        assert_eq!(nvme_bdf.ecam_offset(0x10), (4u64 << 15) | 0x10);

        let nvme_dev = PciDeviceConfig::new(nvme_bdf, 0x1B36, 0x0010, 0x01, 0x08, 0x02)
            .with_bar(PciBar::new_mem64(0, 0x4000, false))
            .with_bar(PciBar::new_io(4, 0x100))
            .with_msi()
            .with_msix(0, 0x2000, 8);
        pci.register_device(nvme_dev);

        // Non-existent BDF reads 0xFFFF_FFFF.
        assert_eq!(pci.ecam_read_u32(PciBdf::new(0, 31, 7), 0), 0xFFFF_FFFF);

        // Vendor/Device ID read via ECAM.
        assert_eq!(pci.ecam_read_u32(nvme_bdf, PCI_REG_VENDOR_ID), 0x0010_1B36);

        // BAR sizing and allocation.
        assert_eq!(pci.probe_bar_size(nvme_bdf, 0).unwrap(), 0x4000);
        assert_eq!(pci.probe_bar_size(nvme_bdf, 4).unwrap(), 0x100);
        let bars = pci.allocate_bars(nvme_bdf).unwrap();
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].0, 0);
        assert_eq!(bars[0].2, 0x4000);
        assert_eq!(bars[0].1 % 0x4000, 0);
        assert_eq!(bars[1].0, 4);
        assert_eq!(bars[1].2, 0x100);
        let cmd = (pci.ecam_read_u32(nvme_bdf, PCI_REG_COMMAND) & 0xFFFF) as u16;
        assert_ne!(cmd & PCI_CMD_BUS_MASTER, 0);
        assert_ne!(cmd & PCI_CMD_MEM_SPACE, 0);
        assert_ne!(cmd & PCI_CMD_IO_SPACE, 0);

        // MSI configuration and delivery.
        pci.configure_msi(nvme_bdf, 0x40, 2).unwrap();
        let msi_irq = pci.fire_msi_interrupt(nvme_bdf).unwrap();
        assert_eq!(msi_irq.vector, 0x40);
        assert_eq!(msi_irq.target_apic_id, 2);
        assert!(!msi_irq.is_msix);

        // MSI-X vector table routing and masking.
        pci.configure_msix_vector(nvme_bdf, 3, 0x61, 5).unwrap();
        let msix_irq = pci.fire_msix_interrupt(nvme_bdf, 3).unwrap();
        assert_eq!(msix_irq.vector, 0x61);
        assert_eq!(msix_irq.target_apic_id, 5);
        assert!(msix_irq.is_msix);
        assert_eq!(msix_irq.msix_entry, Some(3));

        pci.set_msix_vector_masked(nvme_bdf, 3, true).unwrap();
        assert_eq!(
            pci.fire_msix_interrupt(nvme_bdf, 3),
            Err(AcpiPciError::InterruptMasked {
                bdf: nvme_bdf,
                index: 3
            })
        );
    }
}
