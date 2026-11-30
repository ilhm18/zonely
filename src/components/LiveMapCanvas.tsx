import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  Map as GoogleMap,
  AdvancedMarker,
  InfoWindow,
  useMap,
  useMapsLibrary,
  useAdvancedMarkerRef,
  MapMouseEvent,
} from '@vis.gl/react-google-maps';
import {
  Navigation,
  MapPin,
  Search,
  Crosshair,
  Compass,
  X,
  Snowflake,
  EyeOff,
  Home,
  ExternalLink,
  MessageCircle,
} from 'lucide-react';
import type { CircleMember, SharedWaypoint, CircleReaction } from '../types.ts';
import {
  AVATAR_PRESETS,
  REACTION_PRESETS,
  calculateDistanceMeters,
  formatDistance,
  formatRelativeTime,
  getDisplayName,
  mapPlaceTypesToIndonesianStatus,
  buildGoogleMapsDirectionsUrl,
} from '../constants.ts';

export interface ActiveRouteSummary {
  targetName: string;
  distanceText: string;
  durationText: string;
  travelMode: 'DRIVING' | 'WALKING';
}

interface LiveMapCanvasProps {
  isDark: boolean;
  selfMember: CircleMember;
  members: CircleMember[];
  waypoint: SharedWaypoint | null;
  activeReactions: Record<string, CircleReaction>;
  selectedMemberId: string | null;
  onSelectMember: (id: string | null) => void;
  onSendReaction: (toId: string | 'all', emoji: string, label: string) => void;
  onManualMove: (lat: number, lng: number) => void;
  onSetWaypoint: (wp: { title: string; note: string; lat: number; lng: number } | null) => void;
  mapClickMode: 'none' | 'move_self' | 'set_waypoint';
  setMapClickMode: (mode: 'none' | 'move_self' | 'set_waypoint') => void;
  routeTarget: { lat: number; lng: number; name: string; mode: 'DRIVING' | 'WALKING' } | null;
  setRouteTarget: (
    target: { lat: number; lng: number; name: string; mode: 'DRIVING' | 'WALKING' } | null
  ) => void;
  onRouteSummaryChange: (summary: ActiveRouteSummary | null) => void;
  homeCoords: { lat: number; lng: number } | null;
  onAutoPlaceDetected: (result: {
    statusText: string;
    placeName: string | null;
    lat: number;
    lng: number;
  }) => void;
  onStartPrivateChat: (memberId: string) => void;
}

interface PlacePredictionItem {
  placeId: string;
  mainText: string;
  secondaryText: string;
  placePrediction: any;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('429') ||
    msg.includes('OverQuotaMapError') ||
    msg.includes('QuotaExceededError')
  );
}

/**
 * Renders an individual member marker with Zonely avatar pin, unboxed metadata,
 * floating reaction bursts, and anchored InfoWindow.
 */
function MemberMarkerItem({
  member,
  isSelf,
  selfMember,
  isSelected,
  reaction,
  onSelect,
  onNavigateTo,
  onSendReaction,
  onStartPrivateChat,
}: {
  member: CircleMember;
  isSelf: boolean;
  selfMember: CircleMember;
  isSelected: boolean;
  reaction?: CircleReaction;
  onSelect: () => void;
  onNavigateTo: (mode: 'DRIVING' | 'WALKING') => void;
  onSendReaction: (emoji: string, label: string) => void;
  onStartPrivateChat: () => void;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const preset = AVATAR_PRESETS.find((a) => a.id === member.avatarId) || AVATAR_PRESETS[0];
  const displayName = getDisplayName(member.name);

  const distMeters = isSelf
    ? 0
    : calculateDistanceMeters(selfMember.lat, selfMember.lng, member.lat, member.lng);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: member.lat, lng: member.lng }}
        onClick={onSelect}
        zIndex={isSelf ? 50 : isSelected ? 40 : 20}
        title={displayName}
      >
        <div className="relative flex flex-col items-center cursor-pointer select-none group">
          {/* Floating Reaction Burst */}
          {reaction && (
            <div
              key={reaction.id}
              className="absolute -top-14 z-30 flex items-center gap-1.5 bg-slate-900 dark:bg-indigo-600 text-white px-3 py-1.5 rounded-2xl shadow-lg text-xs font-semibold whitespace-nowrap animate-bounce"
            >
              <span className="text-base">{reaction.emoji}</span>
              <span>{reaction.label}</span>
            </div>
          )}

          {/* Auto-detected Status speech bubble above pin */}
          {member.statusText && (
            <div className="mb-1 px-2.5 py-0.5 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-slate-200/90 dark:border-slate-700/90 rounded-lg shadow-sm text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap max-w-[175px] truncate">
              {member.statusText}
            </div>
          )}

          {/* Avatar Container (Custom Photo or Emoji Preset) */}
          <div
            className="relative w-12 h-12 rounded-2xl flex items-center justify-center shadow-md transition-transform duration-150 group-hover:scale-105 bg-white dark:bg-slate-900"
            style={{
              border: `3px solid ${member.color || preset.color}`,
            }}
          >
            {member.avatarPhotoUrl ? (
              <img
                src={member.avatarPhotoUrl}
                alt={displayName}
                className="w-full h-full object-cover rounded-[12px]"
              />
            ) : (
              <span className="text-2xl leading-none">{preset.emoji}</span>
            )}

            {/* Ghost / Frozen indicator icon */}
            {member.ghostMode === 'frozen' && (
              <span
                title="Lokasi Dibekukan"
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-sky-600 text-white flex items-center justify-center shadow-sm"
              >
                <Snowflake className="w-3 h-3" />
              </span>
            )}
            {member.ghostMode === 'hidden' && isSelf && (
              <span
                title="Mode Sembunyi Aktif"
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-800 dark:bg-slate-700 text-white flex items-center justify-center shadow-sm"
              >
                <EyeOff className="w-3 h-3" />
              </span>
            )}
          </div>

          {/* Pointer triangle */}
          <div
            className="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] -mt-[1px]"
            style={{ borderTopColor: member.color || preset.color }}
          />

          {/* Clean Name & Unboxed Telemetry Label underneath */}
          <div className="mt-1 px-2.5 py-1 bg-slate-900/92 dark:bg-slate-950/95 border border-transparent dark:border-slate-800 backdrop-blur-sm text-white rounded-lg shadow-sm flex flex-col items-center">
            <span className="text-xs font-semibold leading-tight whitespace-nowrap">
              {displayName} {isSelf ? '(Kamu)' : ''}
            </span>
            <div className="flex items-center gap-1 text-[10px] text-slate-300 font-mono tabular-nums whitespace-nowrap mt-0.5">
              <span>{Math.round(member.speedKmh)} km/j</span>
              {member.batteryLevel !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {member.batteryLevel}%{member.isCharging ? '⚡' : ''}
                  </span>
                </>
              )}
              {!isSelf && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatDistance(distMeters)}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow
          anchor={marker}
          onCloseClick={onSelect}
          maxWidth={290}
        >
          <div className="p-1.5 text-slate-900 bg-white rounded-lg min-w-[235px]">
            <div className="flex items-center gap-2.5 pb-2 border-b border-slate-100">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 overflow-hidden bg-slate-50"
                style={{ border: `2px solid ${member.color || preset.color}` }}
              >
                {member.avatarPhotoUrl ? (
                  <img
                    src={member.avatarPhotoUrl}
                    alt={displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-lg leading-none">{preset.emoji}</span>
                )}
              </div>
              <div className="min-w-0">
                <h4 className="font-bold text-sm text-slate-900 truncate">
                  {displayName} {isSelf ? '(Kamu)' : ''}
                </h4>
                {member.username && (
                  <p className="text-[11px] font-mono text-slate-500 truncate">
                    @{member.username}
                  </p>
                )}
                <p className="text-xs text-slate-600 mt-0.5">
                  {member.statusText || 'Aktif di peta'} · {formatRelativeTime(member.lastUpdated)}
                </p>
                {member.detectedPlaceName &&
                  member.detectedPlaceName !== 'Rumah' &&
                  !member.statusText?.includes(member.detectedPlaceName) && (
                    <p className="text-[11px] text-indigo-600 font-medium truncate mt-0.5">
                      📍 {member.detectedPlaceName}
                    </p>
                  )}
              </div>
            </div>

            <div className="py-2 text-xs text-slate-600 font-mono tabular-nums flex items-center justify-between">
              <span>Kecepatan: {Math.round(member.speedKmh)} km/j</span>
              <span>·</span>
              <span>
                Baterai:{' '}
                {member.batteryLevel !== null
                  ? `${member.batteryLevel}%${member.isCharging ? '⚡' : ''}`
                  : 'N/A'}
              </span>
            </div>

            {!isSelf && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onNavigateTo('DRIVING')}
                    className="flex-1 py-1.5 px-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    <span>Rute Mobil</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateTo('WALKING')}
                    className="py-1.5 px-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                  >
                    Jalan Kaki
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <a
                    href={buildGoogleMapsDirectionsUrl(
                      selfMember.lat,
                      selfMember.lng,
                      member.lat,
                      member.lng,
                      'DRIVING'
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Google Maps</span>
                  </a>
                  <button
                    type="button"
                    onClick={onStartPrivateChat}
                    className="flex-1 py-1.5 px-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Chat Pribadi</span>
                  </button>
                </div>

                <div className="pt-1 border-t border-slate-100">
                  <p className="text-[11px] text-slate-500 mb-1.5">Kirim Sapaan Kilat (Ping):</p>
                  <div className="grid grid-cols-3 gap-1">
                    {REACTION_PRESETS.slice(0, 6).map((rx) => (
                      <button
                        key={rx.emoji}
                        type="button"
                        onClick={() => onSendReaction(rx.emoji, rx.label)}
                        className="py-1 px-1.5 bg-slate-50 hover:bg-indigo-50 border border-slate-200/80 rounded-md text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer"
                        title={rx.label}
                      >
                        <span>{rx.emoji}</span>
                        <span className="text-[10px] font-medium text-slate-700 truncate">
                          {rx.label.replace('!', '')}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
}

/**
 * Child controller inside <GoogleMap> that manages Routes API polylines, Places Autocomplete,
 * and imperative camera centering.
 */
function MapInnerController({
  selfMember,
  members,
  waypoint,
  selectedMemberId,
  routeTarget,
  onRouteSummaryChange,
  onJumpToLocation,
  onSetWaypoint,
  homeCoords,
  onAutoPlaceDetected,
}: {
  selfMember: CircleMember;
  members: CircleMember[];
  waypoint: SharedWaypoint | null;
  selectedMemberId: string | null;
  routeTarget: { lat: number; lng: number; name: string; mode: 'DRIVING' | 'WALKING' } | null;
  onRouteSummaryChange: (summary: ActiveRouteSummary | null) => void;
  onJumpToLocation: (lat: number, lng: number) => void;
  onSetWaypoint: (wp: { title: string; note: string; lat: number; lng: number }) => void;
  homeCoords: { lat: number; lng: number } | null;
  onAutoPlaceDetected: (result: {
    statusText: string;
    placeName: string | null;
    lat: number;
    lng: number;
  }) => void;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const placesLib = useMapsLibrary('places');
  const polylinesRef = useRef<Array<{ setMap: (m: any) => void; setOptions: (o: any) => void }>>([]);

  // Track last coordinate queried for nearby place auto-detection
  const lastPlaceQueryRef = useRef<{ lat: number; lng: number; homeKey: string } | null>(null);

  // Search box state using Places API (New) programmatic AutocompleteSuggestion
  const [searchQuery, setSearchQuery] = useState('');
  const [predictions, setPredictions] = useState<PlacePredictionItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const sessionTokenRef = useRef<unknown>(null);

  // Automatic location-aware status detector using Places API (New) Place.searchNearby
  useEffect(() => {
    if (selfMember.ghostMode !== 'live') return;
    if (selfMember.speedKmh >= 6) return;

    const currentLat = selfMember.lat;
    const currentLng = selfMember.lng;
    const homeKey = homeCoords ? `${homeCoords.lat.toFixed(4)},${homeCoords.lng.toFixed(4)}` : 'none';

    // 1. Check saved Home geofence first (within 120m -> Lagi di rumah)
    if (
      homeCoords &&
      calculateDistanceMeters(currentLat, currentLng, homeCoords.lat, homeCoords.lng) <= 120
    ) {
      lastPlaceQueryRef.current = { lat: currentLat, lng: currentLng, homeKey };
      onAutoPlaceDetected({
        statusText: 'Lagi di rumah',
        placeName: 'Rumah',
        lat: currentLat,
        lng: currentLng,
      });
      return;
    }

    if (!placesLib) return;

    // Avoid redundant Places API requests if stationary within 25m of last queried coordinate
    if (lastPlaceQueryRef.current && lastPlaceQueryRef.current.homeKey === homeKey) {
      const movedMeters = calculateDistanceMeters(
        lastPlaceQueryRef.current.lat,
        lastPlaceQueryRef.current.lng,
        currentLat,
        currentLng
      );
      if (movedMeters < 25) {
        return;
      }
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const Place = (placesLib as any).Place;
        if (!Place || typeof Place.searchNearby !== 'function') {
          if (!cancelled) {
            lastPlaceQueryRef.current = { lat: currentLat, lng: currentLng, homeKey };
            onAutoPlaceDetected({
              statusText: 'Lagi di rumah',
              placeName: null,
              lat: currentLat,
              lng: currentLng,
            });
          }
          return;
        }

        const { places } = await Place.searchNearby({
          fields: ['displayName', 'primaryType', 'types', 'location'],
          locationRestriction: {
            center: { lat: currentLat, lng: currentLng },
            radius: 75,
          },
          maxResultCount: 5,
        });

        if (cancelled) return;
        lastPlaceQueryRef.current = { lat: currentLat, lng: currentLng, homeKey };

        if (Array.isArray(places) && places.length > 0) {
          // Prioritize recognized venue types (cafe, restaurant, mall, school, office, etc.)
          const PRIORITY_TYPES = new Set([
            'cafe',
            'coffee_shop',
            'tea_house',
            'bakery',
            'restaurant',
            'fast_food_restaurant',
            'food_court',
            'shopping_mall',
            'supermarket',
            'convenience_store',
            'school',
            'university',
            'hospital',
            'mosque',
            'church',
            'gym',
            'fitness_center',
            'park',
            'train_station',
            'subway_station',
            'airport',
            'hotel',
            'corporate_office',
            'coworking_space',
            'gas_station',
            'apartment_building',
            'housing_complex',
          ]);

          let chosen = places[0];
          for (const candidate of places) {
            const candidateTypes: string[] = [
              ...(candidate.primaryType ? [candidate.primaryType] : []),
              ...(Array.isArray(candidate.types) ? candidate.types : []),
            ];
            if (candidateTypes.some((t) => PRIORITY_TYPES.has(String(t).toLowerCase()))) {
              chosen = candidate;
              break;
            }
          }

          const combinedTypes: string[] = [
            ...(chosen.primaryType ? [chosen.primaryType] : []),
            ...(Array.isArray(chosen.types) ? chosen.types : []),
          ];
          const rawName =
            typeof chosen.displayName === 'string'
              ? chosen.displayName
              : chosen.displayName?.text || '';

          const mapped = mapPlaceTypesToIndonesianStatus(combinedTypes, rawName);
          onAutoPlaceDetected({
            statusText: mapped.statusText,
            placeName: mapped.placeName,
            lat: currentLat,
            lng: currentLng,
          });
        } else {
          onAutoPlaceDetected({
            statusText: 'Lagi di rumah',
            placeName: null,
            lat: currentLat,
            lng: currentLng,
          });
        }
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        if (!cancelled) {
          lastPlaceQueryRef.current = { lat: currentLat, lng: currentLng, homeKey };
          onAutoPlaceDetected({
            statusText: 'Lagi di rumah',
            placeName: null,
            lat: currentLat,
            lng: currentLng,
          });
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    placesLib,
    selfMember.lat,
    selfMember.lng,
    selfMember.speedKmh,
    selfMember.ghostMode,
    homeCoords?.lat,
    homeCoords?.lng,
    onAutoPlaceDetected,
  ]);

  // Pan camera when a member is selected from the sidebar
  useEffect(() => {
    if (!map || !selectedMemberId) return;
    const target = members.find((m) => m.id === selectedMemberId);
    if (target && (target.ghostMode !== 'hidden' || target.id === selfMember.id)) {
      map.panTo({ lat: target.lat, lng: target.lng });
    }
  }, [map, selectedMemberId]);

  // Compute and render live route polyline using Modern Routes API (Route.computeRoutes)
  useEffect(() => {
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    if (!map || !routesLib || !routeTarget) {
      onRouteSummaryChange(null);
      return;
    }

    let cancelled = false;

    const request = {
      origin: { lat: selfMember.lat, lng: selfMember.lng },
      destination: { lat: routeTarget.lat, lng: routeTarget.lng },
      travelMode: routeTarget.mode,
      fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
    };

    (routesLib.Route as any)
      .computeRoutes(request)
      .then(({ routes }: { routes: any[] }) => {
        if (cancelled) return;
        if (!routes || routes.length === 0) {
          onRouteSummaryChange(null);
          return;
        }
        const primaryRoute = routes[0];
        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((polyline: any) => {
          polyline.setOptions({
            strokeColor: '#6366F1',
            strokeWeight: 5,
            strokeOpacity: 0.92,
          });
          polyline.setMap(map);
        });
        polylinesRef.current = newPolylines;

        if (primaryRoute.viewport) {
          map.fitBounds(primaryRoute.viewport, 60);
        }

        const distKm = ((primaryRoute.distanceMeters ?? 0) / 1000).toFixed(1);
        const durMin = Math.max(1, Math.round((primaryRoute.durationMillis ?? 0) / 60000));

        onRouteSummaryChange({
          targetName: routeTarget.name,
          distanceText: `${distKm} km`,
          durationText: `${durMin} mnt`,
          travelMode: routeTarget.mode,
        });
      })
      .catch((err: unknown) => {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        console.error('Routes API computeRoutes error:', err);
        if (!cancelled) {
          onRouteSummaryChange(null);
        }
      });

    return () => {
      cancelled = true;
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [
    map,
    routesLib,
    routeTarget?.lat,
    routeTarget?.lng,
    routeTarget?.mode,
    routeTarget?.name,
    selfMember.lat,
    selfMember.lng,
  ]);

  // Places API (New): AutocompleteSuggestion.fetchAutocompleteSuggestions
  useEffect(() => {
    if (!placesLib || searchQuery.trim().length < 2) {
      setPredictions([]);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        setIsSearching(true);
        const AutocompleteSuggestion = (placesLib as any).AutocompleteSuggestion;
        const AutocompleteSessionToken = (placesLib as any).AutocompleteSessionToken;
        if (!AutocompleteSuggestion) return;

        if (!sessionTokenRef.current && AutocompleteSessionToken) {
          sessionTokenRef.current = new AutocompleteSessionToken();
        }

        const response = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: searchQuery.trim(),
          sessionToken: sessionTokenRef.current || undefined,
        });

        const suggestions = response?.suggestions || [];
        const mapped: PlacePredictionItem[] = suggestions
          .filter((s: any) => s.placePrediction)
          .slice(0, 5)
          .map((s: any) => ({
            placeId: s.placePrediction.placeId,
            mainText:
              s.placePrediction.mainText?.text ||
              s.placePrediction.text?.text ||
              'Lokasi',
            secondaryText: s.placePrediction.secondaryText?.text || '',
            placePrediction: s.placePrediction,
          }));
        setPredictions(mapped);
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setPredictions([]);
      } finally {
        setIsSearching(false);
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [placesLib, searchQuery]);

  const handleSelectPrediction = async (item: PlacePredictionItem, asWaypoint: boolean) => {
    try {
      const place = item.placePrediction.toPlace();
      await place.fetchFields({
        fields: ['displayName', 'location', 'formattedAddress'],
      });
      // Reset session token after fetchFields completes a session
      sessionTokenRef.current = null;
      setPredictions([]);
      setSearchQuery('');

      if (place.location) {
        const lat =
          typeof place.location.lat === 'function'
            ? place.location.lat()
            : place.location.lat;
        const lng =
          typeof place.location.lng === 'function'
            ? place.location.lng()
            : place.location.lng;

        if (map) {
          map.panTo({ lat, lng });
          map.setZoom(16);
        }

        if (asWaypoint) {
          onSetWaypoint({
            title: place.displayName || item.mainText,
            note: place.formattedAddress || item.secondaryText || 'Titik Kumpul Circle',
            lat,
            lng,
          });
        } else {
          onJumpToLocation(lat, lng);
        }
      }
    } catch (err) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      console.error('Place fetchFields error:', err);
    }
  };

  const handleFitAllMembers = () => {
    if (!map) return;
    const visible = members.filter(
      (m) => m.ghostMode !== 'hidden' || m.id === selfMember.id
    );
    if (visible.length === 1) {
      map.panTo({ lat: visible[0].lat, lng: visible[0].lng });
      map.setZoom(15);
      return;
    }
    const gMaps = (window as any).google?.maps;
    if (!gMaps?.LatLngBounds) return;
    const bounds = new gMaps.LatLngBounds();
    visible.forEach((m) => bounds.extend({ lat: m.lat, lng: m.lng }));
    if (waypoint) {
      bounds.extend({ lat: waypoint.lat, lng: waypoint.lng });
    }
    map.fitBounds(bounds, 70);
  };

  return (
    <>
      {/* Floating Top-Left Search Bar (Places API New) — Responsive for Mobile & Tablet */}
      <div className="absolute top-3 left-3 right-3 sm:right-auto sm:top-4 sm:left-4 z-20 sm:w-80">
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/90 rounded-2xl shadow-md px-3.5 py-2.5 sm:py-2 flex items-center gap-2 transition-colors">
          <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari tempat atau titik kumpul..."
            className="w-full text-sm text-slate-800 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 bg-transparent focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setPredictions([]);
              }}
              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              aria-label="Bersihkan pencarian"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {predictions.length > 0 && (
          <div className="mt-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800 max-h-[52vh] overflow-y-auto">
            {predictions.map((item) => (
              <div
                key={item.placeId}
                className="p-3 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
              >
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {item.mainText}
                </div>
                {item.secondaryText && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {item.secondaryText}
                  </div>
                )}
                <div className="flex items-center gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => handleSelectPrediction(item, true)}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium rounded-lg transition-colors cursor-pointer"
                  >
                    Jadikan Titik Kumpul
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectPrediction(item, false)}
                    className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-medium rounded-lg transition-colors cursor-pointer"
                  >
                    Lihat di Peta
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {isSearching && (
          <div className="mt-1 px-3 py-1.5 bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 rounded-xl text-[11px] text-slate-500 dark:text-slate-400 shadow-sm">
            Mencari lokasi...
          </div>
        )}
      </div>

      {/* Floating Bottom-Left Camera Controls */}
      <div className="absolute bottom-4 left-3 sm:bottom-6 sm:left-4 z-20 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (map) {
              map.panTo({ lat: selfMember.lat, lng: selfMember.lng });
              map.setZoom(16);
            }
          }}
          className="h-11 px-3.5 bg-white/95 dark:bg-slate-900/95 hover:bg-white dark:hover:bg-slate-800 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/90 rounded-2xl shadow-md text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2 transition-all active:scale-95 cursor-pointer"
        >
          <Crosshair className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <span>Lokasiku</span>
        </button>

        <button
          type="button"
          onClick={handleFitAllMembers}
          className="h-11 px-3.5 bg-white/95 dark:bg-slate-900/95 hover:bg-white dark:hover:bg-slate-800 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/90 rounded-2xl shadow-md text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2 transition-all active:scale-95 cursor-pointer"
        >
          <Compass className="w-4 h-4 text-teal-600 dark:text-teal-400" />
          <span>
            <span className="hidden sm:inline">Semua Teman</span>
            <span className="sm:hidden">Semua</span> ({members.length})
          </span>
        </button>
      </div>
    </>
  );
}

export default function LiveMapCanvas({
  isDark,
  selfMember,
  members,
  waypoint,
  activeReactions,
  selectedMemberId,
  onSelectMember,
  onSendReaction,
  onManualMove,
  onSetWaypoint,
  mapClickMode,
  setMapClickMode,
  routeTarget,
  setRouteTarget,
  onRouteSummaryChange,
  homeCoords,
  onAutoPlaceDetected,
  onStartPrivateChat,
}: LiveMapCanvasProps) {
  const [waypointInfoOpen, setWaypointInfoOpen] = useState(false);
  const [waypointMarkerRef, waypointMarker] = useAdvancedMarkerRef();

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;

      if (mapClickMode === 'move_self') {
        onManualMove(latLng.lat, latLng.lng);
      } else if (mapClickMode === 'set_waypoint') {
        onSetWaypoint({
          title: 'Titik Kumpul Zonely',
          note: 'Pin lokasi pertemuan di peta',
          lat: latLng.lat,
          lng: latLng.lng,
        });
        setMapClickMode('none');
      }
    },
    [mapClickMode, onManualMove, onSetWaypoint, setMapClickMode]
  );

  // Filter out members who enabled 'hidden' ghost mode (except self)
  const visibleMembers = members.filter(
    (m) => m.ghostMode !== 'hidden' || m.id === selfMember.id
  );

  return (
    <div className="relative w-full h-full bg-slate-100 dark:bg-slate-950 overflow-hidden transition-colors">
      {/* Interactive Mode Instruction Banner */}
      {mapClickMode !== 'none' && (
        <div className="absolute top-16 sm:top-4 left-3 right-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-30 bg-slate-900/95 dark:bg-indigo-600 text-white px-4 py-2.5 rounded-2xl shadow-lg flex items-center justify-between gap-3 text-xs font-medium">
          <span className="leading-snug">
            {mapClickMode === 'move_self'
              ? 'Ketuk titik mana saja di peta untuk memindahkan posisimu secara real-time.'
              : 'Ketuk titik mana saja di peta untuk memasang Titik Kumpul bersama.'}
          </span>
          <button
            type="button"
            onClick={() => setMapClickMode('none')}
            className="px-2.5 py-1 bg-white/15 hover:bg-white/25 rounded-lg text-[11px] font-semibold shrink-0 cursor-pointer"
          >
            Selesai
          </button>
        </div>
      )}

      <GoogleMap
        mapId="DEMO_MAP_ID"
        colorScheme={isDark ? 'DARK' : 'LIGHT'}
        defaultCenter={{ lat: selfMember.lat, lng: selfMember.lng }}
        defaultZoom={15}
        gestureHandling="greedy"
        disableDefaultUI={false}
        zoomControl={true}
        streetViewControl={false}
        mapTypeControl={false}
        fullscreenControl={false}
        onClick={handleMapClick}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        className="w-full h-full"
      >
        <MapInnerController
          selfMember={selfMember}
          members={members}
          waypoint={waypoint}
          selectedMemberId={selectedMemberId}
          routeTarget={routeTarget}
          onRouteSummaryChange={onRouteSummaryChange}
          onJumpToLocation={(lat, lng) => {
            if (mapClickMode === 'move_self') {
              onManualMove(lat, lng);
            }
          }}
          onSetWaypoint={(wp) => onSetWaypoint(wp)}
          homeCoords={homeCoords}
          onAutoPlaceDetected={onAutoPlaceDetected}
        />

        {/* Personal Saved Home Geofence Pin (visible only on this device) */}
        {homeCoords && (
          <AdvancedMarker
            position={{ lat: homeCoords.lat, lng: homeCoords.lng }}
            zIndex={15}
            title="Lokasi Rumah Tersimpan"
          >
            <div className="flex flex-col items-center pointer-events-none select-none opacity-90">
              <div className="px-2 py-0.5 bg-emerald-600 text-white text-[10px] font-semibold rounded-lg shadow flex items-center gap-1 border border-white dark:border-slate-900">
                <Home className="w-3 h-3" />
                <span>Rumah</span>
              </div>
            </div>
          </AdvancedMarker>
        )}

        {/* Shared Circle Meetup Waypoint Marker */}
        {waypoint && (
          <>
            <AdvancedMarker
              ref={waypointMarkerRef}
              position={{ lat: waypoint.lat, lng: waypoint.lng }}
              onClick={() => setWaypointInfoOpen(true)}
              zIndex={35}
              title={waypoint.title}
            >
              <div className="flex flex-col items-center cursor-pointer group">
                <div className="px-2.5 py-1 bg-amber-500 text-slate-950 font-bold text-xs rounded-xl shadow-md flex items-center gap-1.5 border-2 border-white dark:border-slate-900 group-hover:scale-105 transition-transform">
                  <MapPin className="w-3.5 h-3.5 fill-slate-950" />
                  <span className="whitespace-nowrap">{waypoint.title}</span>
                </div>
                <div className="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[7px] border-t-amber-500" />
              </div>
            </AdvancedMarker>

            {waypointInfoOpen && waypointMarker && (
              <InfoWindow
                anchor={waypointMarker}
                onCloseClick={() => setWaypointInfoOpen(false)}
                maxWidth={260}
              >
                <div className="p-1.5 text-slate-900 bg-white rounded-lg">
                  <div className="font-bold text-sm">{waypoint.title}</div>
                  <p className="text-xs text-slate-600 mt-0.5">{waypoint.note}</p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Dipasang oleh {waypoint.createdByName}
                  </p>
                  <div className="space-y-1.5 mt-2.5">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setRouteTarget({
                            lat: waypoint.lat,
                            lng: waypoint.lng,
                            name: waypoint.title,
                            mode: 'DRIVING',
                          })
                        }
                        className="flex-1 py-1.5 px-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        <span>Rute di Peta</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSetWaypoint(null);
                          setWaypointInfoOpen(false);
                        }}
                        className="py-1.5 px-2.5 bg-slate-100 hover:bg-rose-50 hover:text-rose-600 text-slate-700 text-xs font-medium rounded-lg cursor-pointer"
                      >
                        Hapus
                      </button>
                    </div>
                    <a
                      href={buildGoogleMapsDirectionsUrl(
                        selfMember.lat,
                        selfMember.lng,
                        waypoint.lat,
                        waypoint.lng,
                        'DRIVING'
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Buka di Google Maps</span>
                    </a>
                  </div>
                </div>
              </InfoWindow>
            )}
          </>
        )}

        {/* Member Markers */}
        {visibleMembers.map((member) => (
          <MemberMarkerItem
            key={member.id}
            member={member}
            isSelf={member.id === selfMember.id}
            selfMember={selfMember}
            isSelected={selectedMemberId === member.id}
            reaction={activeReactions[member.id]}
            onSelect={() =>
              onSelectMember(selectedMemberId === member.id ? null : member.id)
            }
            onNavigateTo={(mode) =>
              setRouteTarget({
                lat: member.lat,
                lng: member.lng,
                name: getDisplayName(member.name),
                mode,
              })
            }
            onSendReaction={(emoji, label) => onSendReaction(member.id, emoji, label)}
            onStartPrivateChat={() => onStartPrivateChat(member.id)}
          />
        ))}
      </GoogleMap>
    </div>
  );
}
