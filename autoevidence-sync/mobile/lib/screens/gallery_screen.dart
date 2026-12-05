import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:photo_manager/photo_manager.dart';

import '../models/pairing_config.dart';
import '../services/media_service.dart';
import '../services/storage_service.dart';
import '../services/sync_coordinator.dart';

class GalleryScreen extends StatefulWidget {
  const GalleryScreen({super.key, required this.config});

  final PairingConfig config;

  @override
  State<GalleryScreen> createState() => _GalleryScreenState();
}

class _GalleryScreenState extends State<GalleryScreen> {
  final MediaService _mediaService = MediaService();
  final StorageService _storageService = StorageService();
  final SyncCoordinator _coordinator = SyncCoordinator.instance;

  bool _loading = true;
  bool _hasAccess = false;
  bool _isLimitedAccess = false;

  RequestType _typeFilter = RequestType.common;
  List<AssetPathEntity> _albums = <AssetPathEntity>[];
  AssetPathEntity? _selectedAlbum;
  List<AssetEntity> _assets = <AssetEntity>[];
  int _totalAssetsInAlbum = 0;
  int _currentPage = 0;
  bool _loadingMore = false;
  Map<String, String> _uploadedMap = <String, String>{};

  static const int _pageSize = 60;

  @override
  void initState() {
    super.initState();
    _initGallery();
  }

  Future<void> _initGallery() async {
    setState(() {
      _loading = true;
    });

    final state = await _mediaService.requestDetailedPermission();
    final hasAccess = state.isAuth || state.hasAccess;
    final isLimited = !state.isAuth && state.hasAccess;

    if (!mounted) return;
    if (!hasAccess) {
      setState(() {
        _loading = false;
        _hasAccess = false;
        _isLimitedAccess = false;
      });
      return;
    }

    final uploaded = await _storageService.loadUploadedMap();
    final albums = await _mediaService.loadGalleryAlbums(type: _typeFilter);

    AssetPathEntity? initialAlbum;
    if (albums.isNotEmpty) {
      initialAlbum = albums.firstWhere(
        (a) => a.isAll,
        orElse: () => albums.first,
      );
    }

    if (!mounted) return;
    setState(() {
      _hasAccess = true;
      _isLimitedAccess = isLimited;
      _uploadedMap = uploaded;
      _albums = albums;
      _selectedAlbum = initialAlbum;
    });

    if (initialAlbum != null) {
      await _loadAlbumFirstPage(initialAlbum);
    } else if (mounted) {
      setState(() {
        _loading = false;
        _assets = <AssetEntity>[];
        _totalAssetsInAlbum = 0;
      });
    }
  }

  Future<void> _loadAlbumFirstPage(AssetPathEntity album) async {
    setState(() {
      _loading = true;
      _currentPage = 0;
      _assets = <AssetEntity>[];
    });

    final count = await album.assetCountAsync;
    final items = count == 0
        ? <AssetEntity>[]
        : await album.getAssetListPaged(page: 0, size: _pageSize);

    if (!mounted) return;
    setState(() {
      _selectedAlbum = album;
      _totalAssetsInAlbum = count;
      _assets = items;
      _loading = false;
    });
  }

  Future<void> _loadMore() async {
    final album = _selectedAlbum;
    if (album == null || _loadingMore || _assets.length >= _totalAssetsInAlbum) {
      return;
    }

    setState(() {
      _loadingMore = true;
    });

    final nextPage = _currentPage + 1;
    final more = await album.getAssetListPaged(page: nextPage, size: _pageSize);

    if (!mounted) return;
    setState(() {
      _currentPage = nextPage;
      _assets.addAll(more);
      _loadingMore = false;
    });
  }

  Future<void> _changeTypeFilter(RequestType type) async {
    if (_typeFilter == type) return;
    setState(() {
      _typeFilter = type;
    });
    await _initGallery();
  }

  Future<void> _uploadAsset(AssetEntity asset) async {
    final item = await _mediaService.toTransferItem(asset);
    if (!mounted) return;
    if (item == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not read file on disk.')),
      );
      return;
    }

    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Queued ${item.fileName} for upload')),
    );

    await _coordinator.uploadManualItem(config: widget.config, item: item);
    final updatedMap = await _storageService.loadUploadedMap();
    if (!mounted) return;
    setState(() {
      _uploadedMap = updatedMap;
    });
  }

  void _showAssetDetails(AssetEntity asset) {
    final isVideo = asset.type == AssetType.video;
    final isUploaded = _uploadedMap.containsKey(asset.id);
    final relPath = (asset.relativePath ?? '').trim();

    showModalBottomSheet<void>(
      context: context,
      builder: (ctx) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  asset.title ?? asset.id,
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                const SizedBox(height: 8),
                Text('Type: ${isVideo ? 'Video' : 'Image'}'),
                Text('Folder: ${relPath.isEmpty ? '(unknown)' : relPath}'),
                Text('Created: ${asset.createDateTime.toLocal()}'),
                if (isVideo) Text('Duration: ${asset.duration}s'),
                const SizedBox(height: 16),
                ElevatedButton.icon(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    _uploadAsset(asset);
                  },
                  icon: Icon(isUploaded ? Icons.check : Icons.cloud_upload),
                  label: Text(
                    isUploaded ? 'Already uploaded (tap to re-check)' : 'Upload to Laptop',
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  String _formatDuration(int seconds) {
    final mins = seconds ~/ 60;
    final secs = seconds % 60;
    return '${mins.toString().padLeft(2, '0')}:${secs.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Phone Gallery'),
        actions: [
          IconButton(
            onPressed: _initGallery,
            icon: const Icon(Icons.refresh),
            tooltip: 'Reload gallery',
          ),
        ],
      ),
      body: !_hasAccess && !_loading
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.photo_library_outlined, size: 56),
                    const SizedBox(height: 12),
                    const Text(
                      'Gallery permission is needed to view phone videos and images.',
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 16),
                    ElevatedButton(
                      onPressed: () async {
                        await PhotoManager.openSetting();
                        if (mounted) {
                          await _initGallery();
                        }
                      },
                      child: const Text('Open App Permissions'),
                    ),
                  ],
                ),
              ),
            )
          : Column(
              children: [
                if (_isLimitedAccess)
                  Container(
                    width: double.infinity,
                    color: Colors.amber.shade100,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 8,
                    ),
                    child: Row(
                      children: [
                        const Expanded(
                          child: Text(
                            'Limited photo/video access is active. Allow all media to see the entire gallery.',
                            style: TextStyle(fontSize: 12),
                          ),
                        ),
                        TextButton(
                          onPressed: () async {
                            await PhotoManager.openSetting();
                            if (mounted) {
                              await _initGallery();
                            }
                          },
                          child: const Text('Allow all'),
                        ),
                      ],
                    ),
                  ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
                  child: InputDecorator(
                    decoration: const InputDecoration(
                      labelText: 'Folder / Album',
                      border: OutlineInputBorder(),
                      contentPadding: EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 4,
                      ),
                    ),
                    child: DropdownButtonHideUnderline(
                      child: DropdownButton<AssetPathEntity>(
                        isExpanded: true,
                        value: _selectedAlbum,
                        items: _albums.map((album) {
                          return DropdownMenuItem<AssetPathEntity>(
                            value: album,
                            child: Text(
                              album.isAll ? 'All Phone Media' : album.name,
                              overflow: TextOverflow.ellipsis,
                            ),
                          );
                        }).toList(),
                        onChanged: (album) {
                          if (album != null) {
                            _loadAlbumFirstPage(album);
                          }
                        },
                      ),
                    ),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: Row(
                    children: [
                      ChoiceChip(
                        label: const Text('All'),
                        selected: _typeFilter == RequestType.common,
                        onSelected: (_) => _changeTypeFilter(RequestType.common),
                      ),
                      const SizedBox(width: 8),
                      ChoiceChip(
                        label: const Text('Videos'),
                        selected: _typeFilter == RequestType.video,
                        onSelected: (_) => _changeTypeFilter(RequestType.video),
                      ),
                      const SizedBox(width: 8),
                      ChoiceChip(
                        label: const Text('Images'),
                        selected: _typeFilter == RequestType.image,
                        onSelected: (_) => _changeTypeFilter(RequestType.image),
                      ),
                      const Spacer(),
                      Text(
                        '$_totalAssetsInAlbum items',
                        style: const TextStyle(
                          fontSize: 12,
                          color: Colors.black54,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 6),
                Expanded(
                  child: _loading
                      ? const Center(child: CircularProgressIndicator())
                      : _assets.isEmpty
                          ? const Center(
                              child: Text('No videos or images found in this folder.'),
                            )
                          : NotificationListener<ScrollNotification>(
                              onNotification: (notification) {
                                if (notification.metrics.pixels >=
                                    notification.metrics.maxScrollExtent - 300) {
                                  _loadMore();
                                }
                                return false;
                              },
                              child: GridView.builder(
                                padding: const EdgeInsets.all(6),
                                gridDelegate:
                                    const SliverGridDelegateWithFixedCrossAxisCount(
                                  crossAxisCount: 3,
                                  crossAxisSpacing: 4,
                                  mainAxisSpacing: 4,
                                ),
                                itemCount: _assets.length,
                                itemBuilder: (context, index) {
                                  final asset = _assets[index];
                                  final isUploaded =
                                      _uploadedMap.containsKey(asset.id);
                                  return _AssetThumbnailTile(
                                    asset: asset,
                                    isUploaded: isUploaded,
                                    durationText: asset.type == AssetType.video
                                        ? _formatDuration(asset.duration)
                                        : null,
                                    onTap: () => _showAssetDetails(asset),
                                  );
                                },
                              ),
                            ),
                ),
                if (_loadingMore)
                  const Padding(
                    padding: EdgeInsets.all(8),
                    child: LinearProgressIndicator(),
                  ),
              ],
            ),
    );
  }
}

class _AssetThumbnailTile extends StatefulWidget {
  const _AssetThumbnailTile({
    required this.asset,
    required this.isUploaded,
    required this.onTap,
    this.durationText,
  });

  final AssetEntity asset;
  final bool isUploaded;
  final String? durationText;
  final VoidCallback onTap;

  @override
  State<_AssetThumbnailTile> createState() => _AssetThumbnailTileState();
}

class _AssetThumbnailTileState extends State<_AssetThumbnailTile> {
  late final Future<Uint8List?> _thumbFuture;

  @override
  void initState() {
    super.initState();
    _thumbFuture = widget.asset.thumbnailDataWithSize(
      const ThumbnailSize.square(220),
    );
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: widget.onTap,
      child: Stack(
        fit: StackFit.expand,
        children: [
          FutureBuilder<Uint8List?>(
            future: _thumbFuture,
            builder: (context, snapshot) {
              final bytes = snapshot.data;
              if (bytes == null) {
                return Container(
                  color: Colors.grey.shade200,
                  child: Icon(
                    widget.asset.type == AssetType.video
                        ? Icons.videocam
                        : Icons.image,
                    color: Colors.grey,
                  ),
                );
              }
              return Image.memory(
                bytes,
                fit: BoxFit.cover,
                errorBuilder: (_, __, ___) {
                  return Container(
                    color: Colors.grey.shade200,
                    child: Icon(
                      widget.asset.type == AssetType.video
                          ? Icons.videocam
                          : Icons.broken_image,
                      color: Colors.grey,
                    ),
                  );
                },
              );
            },
          ),
          if (widget.durationText != null)
            Positioned(
              right: 4,
              bottom: 4,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                decoration: BoxDecoration(
                  color: Colors.black87,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.videocam,
                      size: 11,
                      color: Colors.white,
                    ),
                    const SizedBox(width: 3),
                    Text(
                      widget.durationText!,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (widget.isUploaded)
            Positioned(
              top: 4,
              right: 4,
              child: Container(
                padding: const EdgeInsets.all(2),
                decoration: const BoxDecoration(
                  color: Colors.green,
                  shape: BoxShape.circle,
                ),
                child: const Icon(
                  Icons.check,
                  size: 12,
                  color: Colors.white,
                ),
              ),
            ),
        ],
      ),
    );
  }
}
