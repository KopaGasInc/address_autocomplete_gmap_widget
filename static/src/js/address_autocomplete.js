/** @odoo-module **/

import { Component, useRef,onWillStart,onMounted,onPatched } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardFieldProps } from "@web/views/fields/standard_field_props";
import { _t } from "@web/core/l10n/translation";
import { useService } from "@web/core/utils/hooks";
import { CharField, charField } from "@web/views/fields/char/char_field";

// Google's official inline bootstrap loader for the Maps JavaScript API
// (https://developers.google.com/maps/documentation/javascript/load-maps-js-api).
// Running this snippet defines google.maps.importLibrary synchronously and then
// loads the API on demand (loading=async semantics) on the first importLibrary
// call. Loading the maps/api/js URL directly via loadJS does NOT reliably
// define importLibrary, hence the bootstrap snippet. Guarded so it only
// bootstraps once even when several widget instances mount together.
function bootstrapGoogleMaps(apiKey) {
    if (window.google && window.google.maps && window.google.maps.importLibrary) {
        return;
    }
    (g=>{var h,a,k,p="The Google Maps JavaScript API",c="google",l="importLibrary",q="__ib__",m=document,b=window;b=b[c]||(b[c]={});var d=b.maps||(b.maps={}),r=new Set,e=new URLSearchParams,u=()=>h||(h=new Promise(async(f,n)=>{await (a=m.createElement("script"));e.set("libraries",[...r]+"");for(k in g)e.set(k.replace(/[A-Z]/g,t=>"_"+t[0].toLowerCase()),g[k]);e.set("callback",c+".maps."+q);a.src=`https://maps.${c}apis.com/maps/api/js?`+e;d[q]=f;a.onerror=()=>h=n(Error(p+" could not load."));a.nonce=m.querySelector("script[nonce]")?.nonce||"";m.head.append(a)}));d[l]?console.warn(p+" only loads once. Ignoring:",g):d[l]=(f,...n)=>r.add(f)&&u().then(()=>d[l](f,...n))})({
        key: apiKey,
        v: "weekly",
    });
}

export class AddressAutocompleteGmap extends CharField {
    static template = "web.AddressAutocompleteGmap";
    static props = {
        ...CharField.props,
        LatField: { type: String, optional: true },
        LngField: { type: String, optional: true },
        NELatField: { type: String, optional: true},
        NELngField: { type: String, optional: true},
        SWLatField: { type: String, optional: true},
        SWLngField: { type: String, optional: true},
    };

    setup() {
        super.setup();
        this.orm = useService("orm");
        this._gmapApiKey = false;
        this.marker = false;
        this.gmapsReady = false;
        this.mapref = useRef("googleMap");
        this.notification = useService("notification");
        
        // Register the global Maps auth-failure handler before the API loads,
        // so it is in place when Google authenticates the loaded script.
        this._registerMapsAuthFailureHandler();

        // Bind event handlers
        this.onInput = this.onInput.bind(this);
        this.onBlur = this.onBlur.bind(this);
        onWillStart(async () => {
                const api_key = await this._getGMapAPIKey();
                if(!api_key){
                  const msg = _t("Google Map Api Key Not configured yet. Go to Settings and Do it.")
                  this.notification.add(msg, {
                        title: _t("Google Map API Key"),
                        type: "danger",
                        sticky: true,
                    });
                  return;
                }
                // Install google.maps.importLibrary via Google's official
                // inline bootstrap loader, then pull in libraries on demand.
                bootstrapGoogleMaps(api_key);
                // Pull in every library this widget touches. Awaiting these in
                // onWillStart (which OWL blocks on before mount) guarantees the
                // classes — and the google.maps.* namespace the rest of this
                // component reads — are ready by the time onMounted runs.
                await Promise.all([
                    google.maps.importLibrary("maps"),      // Map, Marker, InfoWindow, Polygon, Animation
                    google.maps.importLibrary("places"),    // places.Autocomplete
                    google.maps.importLibrary("geocoding"), // Geocoder
                    google.maps.importLibrary("core"),      // LatLng, LatLngBounds
                ]);
                this.gmapsReady = true;
        });
        onMounted(()=>{
                // Bail out cleanly if the API never loaded (missing key or a
                // failed bootstrap) so we don't throw "google is not defined".
                if (!this.gmapsReady) {
                    return;
                }
                // Map Added
                this.map = new google.maps.Map(this.mapref.el, {
                            center: {lat: -25.363, lng: 131.044 },
                            zoom: 6,
                          });

                // Initialize Geocoder for reverse geocoding
                this.geocoder = new google.maps.Geocoder();

                // Store geofence polygons array
                this.geofencePolygons = [];

                // Load and display depot geofences
                this.loadDepotGeofences();

                // Add Autocomplete
                this.autocomplete = new google.maps.places.Autocomplete(this.input.el);
                this.autocomplete.setFields(["place_id", "geometry", "name","address_components"]);
                this.autocomplete.addListener('place_changed',()=>{
                            var place = this.autocomplete.getPlace();
                            if(place.geometry){
                                var value = this.input.el.value;
                                var lat = place.geometry.location.lat();
                                var lng = place.geometry.location.lng();
                                var southwest = place.geometry.viewport.getSouthWest();
                                var northeast = place.geometry.viewport.getNorthEast();

                                var swLat = southwest.lat();
                                var swLng = southwest.lng();
                                var neLat = northeast.lat();
                                var neLng = northeast.lng();

                                this.setMarker(lat,lng,neLat,neLng,swLat,swLng);
                                this.setLatLng(lat,lng,neLat,neLng,swLat,swLng);
                                this.setValue(value);

                                // Auto-populate address fields if they exist
                                this.populateAddressFields(place);

                                // Check geofence status in real-time
                                this.checkGeofenceStatus(lat, lng);
                            }
                    });

                var lat = this.props.record.data[this.props.LatField];
                var lng =  this.props.record.data[this.props.LngField];
                var swLat = this.props.record.data[this.props.SWLatField];
                var swLng = this.props.record.data[this.props.SWLngField];
                var neLat = this.props.record.data[this.props.NELatField];
                var neLng = this.props.record.data[this.props.NELngField];
                if (lat && lng && swLat && swLng && neLat && neLng) {
                    this.setMarker(lat,lng,neLat,neLng,swLat,swLng);
                    this.setLatLng(lat,lng,neLat,neLng,swLat,swLng);

                }
        })
    }

    _registerMapsAuthFailureHandler() {
        // The Maps JS API calls window.gm_authFailure on auth/authorization
        // failures (billing disabled, invalid/expired key, referrer blocked).
        // It never reveals which one, so the message stays generic. Kept free
        // of form-specific guidance (this widget is reused elsewhere) — the
        // prospect save guard delivers the "Incomplete Capture" instruction.
        // Registered once globally and shown once per page load so repeated
        // failures don't stack notifications.
        if (window.gm_authFailure) {
            return;
        }
        const notification = this.notification;
        let shown = false;
        window.gm_authFailure = () => {
            if (shown) {
                return;
            }
            shown = true;
            notification.add(
                _t("The map is temporarily unavailable, so a service location can't be captured right now. Please notify your administrator if this continues."),
                {
                    title: _t("Map Unavailable"),
                    type: "warning",
                    sticky: true,
                }
            );
        };
    }

    setValue(value){
        this.props.record.update({ [this.props.name]: value});
    }
    setLatLng(lat,lng,neLat,neLng,swLat,swLng){
         this.props.record.update({ [this.props.LatField]: lat,
                             [this.props.LngField]: lng,
                             [this.props.NELatField] : neLat,
                             [this.props.NELngField] : neLng,
                             [this.props.SWLatField] : swLat,
                             [this.props.SWLngField] : swLng,
          });
    }
    setMarker(lat,lng,ne_latitude,ne_longitude,sw_latitude,sw_longitude){
        var ne_latitude = ne_latitude
        var ne_longitude = ne_longitude;
        var sw_latitude = sw_latitude;
        var sw_longitude = sw_longitude;
        if(ne_latitude && ne_longitude && sw_latitude && sw_longitude){
            var bounds = new google.maps.LatLngBounds(
              new google.maps.LatLng(sw_latitude, sw_longitude), // Southwest corner
              new google.maps.LatLng(ne_latitude,ne_longitude)  // Northeast corner
            );
           this.map.fitBounds(bounds);

        }

        if(this.marker){
            this.marker.setMap(null);
        }
        this.marker = new google.maps.Marker({
                position: { lat: parseFloat(lat), lng: parseFloat(lng) },
                map: this.map,
                draggable: true,
                title: "Drag to adjust location",
                animation: google.maps.Animation.DROP
            });

        // Create info window for user guidance
        if (!this.infoWindow) {
            this.infoWindow = new google.maps.InfoWindow();
        }

        // Show info window on first marker creation
        const infoContent = `
            <div style="padding: 5px;">
                <strong>📍 Location Pin</strong><br/>
                <small>Drag the pin to adjust the exact location</small>
            </div>
        `;
        this.infoWindow.setContent(infoContent);
        this.infoWindow.open(this.map, this.marker);

        // Auto-close info window after 4 seconds
        setTimeout(() => {
            if (this.infoWindow) {
                this.infoWindow.close();
            }
        }, 4000);

        // Add event listeners
        this.marker.addListener('dragstart', () => {
            if (this.infoWindow) {
                this.infoWindow.close();
            }
        });

        this.marker.addListener('dragend', (event) => {
            this.onMarkerDragEnd(event);

            // Show brief confirmation
            this.infoWindow.setContent('<div style="padding: 5px;"><strong>✓ Location updated</strong></div>');
            this.infoWindow.open(this.map, this.marker);
            setTimeout(() => {
                if (this.infoWindow) {
                    this.infoWindow.close();
                }
            }, 2000);
        });

        // Show info on marker click
        this.marker.addListener('click', () => {
            this.infoWindow.setContent(infoContent);
            this.infoWindow.open(this.map, this.marker);
        });

        this.map.setCenter({lat: parseFloat(lat), lng: parseFloat(lng)});

    }

    onMarkerDragEnd(event) {
        const newLat = event.latLng.lat();
        const newLng = event.latLng.lng();

        // Update coordinates
        this.updateCoordinatesFromDrag(newLat, newLng);

        // Center map on new position
        this.map.setCenter({lat: newLat, lng: newLng});

        // Perform reverse geocoding to update address
        this.reverseGeocode(newLat, newLng);
    }

    updateCoordinatesFromDrag(lat, lng) {
        // Calculate approximate viewport bounds based on current zoom
        const currentBounds = this.map.getBounds();
        if (currentBounds) {
            const ne = currentBounds.getNorthEast();
            const sw = currentBounds.getSouthWest();

            this.setLatLng(
                lat,
                lng,
                ne.lat(),
                ne.lng(),
                sw.lat(),
                sw.lng()
            );
        } else {
            // If no bounds, just update lat/lng
            this.props.record.update({
                [this.props.LatField]: lat,
                [this.props.LngField]: lng
            });
        }
    }

    reverseGeocode(lat, lng) {
        const latlng = { lat: lat, lng: lng };

        this.geocoder.geocode({ location: latlng }, (results, status) => {
            if (status === "OK") {
                if (results[0]) {
                    // Update address field with formatted address
                    const formattedAddress = results[0].formatted_address;
                    this.setValue(formattedAddress);

                    // Update input field visually
                    if (this.input && this.input.el) {
                        this.input.el.value = formattedAddress;
                    }

                    // Create a place-like object for populateAddressFields
                    const placeData = {
                        address_components: results[0].address_components,
                        geometry: {
                            location: {
                                lat: () => lat,
                                lng: () => lng
                            }
                        }
                    };

                    // Auto-populate address fields
                    this.populateAddressFields(placeData);

                    // Check geofence status after marker drag
                    this.checkGeofenceStatus(lat, lng);
                } else {
                    console.log("No results found for reverse geocoding");
                }
            } else {
                console.log("Geocoder failed due to: " + status);
            }
        });
    }

    onInput(ev) {
        // Handle input changes - delegate to parent class if needed
        if (super.onInput) {
            super.onInput(ev);
        }
        // When the user clears the address text, drop the stale coordinates
        // and viewport bounds. Without this, lat/long left over from a prior
        // place_changed event keep driving downstream UI (OTP widgets,
        // geofence-derived flags) and let a save through with a phantom
        // location. place_changed will repopulate the fields when a new
        // suggestion is picked.
        const value = (ev && ev.target && ev.target.value) ? ev.target.value : '';
        if (!value.trim()) {
            this.clearCoordinates();
        }
    }

    onBlur(ev) {
        // Handle blur events - delegate to parent class if needed
        if (super.onBlur) {
            super.onBlur(ev);
        }
    }

    clearCoordinates() {
        if (this.marker) {
            this.marker.setMap(null);
            this.marker = null;
        }
        if (this.infoWindow) {
            this.infoWindow.close();
        }
        const updates = {};
        if (this.props.LatField) updates[this.props.LatField] = false;
        if (this.props.LngField) updates[this.props.LngField] = false;
        if (this.props.NELatField) updates[this.props.NELatField] = false;
        if (this.props.NELngField) updates[this.props.NELngField] = false;
        if (this.props.SWLatField) updates[this.props.SWLatField] = false;
        if (this.props.SWLngField) updates[this.props.SWLngField] = false;
        if (Object.keys(updates).length > 0) {
            this.props.record.update(updates);
        }
    }

    populateAddressFields(place) {
        if (!place.address_components) return;

        const addressComponents = {};
        
        // Parse Google's address components
        place.address_components.forEach(component => {
            const types = component.types;
            
            if (types.includes('street_number')) {
                addressComponents.house_number = component.long_name;
            }
            if (types.includes('route')) {
                addressComponents.street = component.long_name;
            }
            // For areas without route info, use sublocality as street (common in Kenya/Africa)
            if (types.includes('sublocality') || types.includes('sublocality_level_1')) {
                if (!addressComponents.street) { // Only use if route not found
                    addressComponents.street = component.long_name;
                }
            }
            if (types.includes('locality') || types.includes('administrative_area_level_2')) {
                addressComponents.city = component.long_name;
            }
            if (types.includes('administrative_area_level_1')) {
                addressComponents.state = component.long_name;
            }
            if (types.includes('country')) {
                addressComponents.country = component.long_name;
                addressComponents.country_code = component.short_name; // ISO country code
            }
            if (types.includes('postal_code')) {
                addressComponents.zip = component.long_name;
            }
        });

        // Update fields that exist in the current record
        // Clear all address fields first, then set new values to avoid stale data
        const updates = {};
        const fields = this.props.record.data;

        if ('street' in fields) {
            updates.street = addressComponents.street || false;
        }
        if ('house_number' in fields) {
            updates.house_number = addressComponents.house_number || false;
        }
        if ('city' in fields) {
            updates.city = addressComponents.city || false;
        }
        if ('zip' in fields) {
            updates.zip = addressComponents.zip || false;
        }
        if ('country_name' in fields) {
            updates.country_name = addressComponents.country || false;
        }
        if ('country_code' in fields) {
            updates.country_code = addressComponents.country_code || false;
        }

        // Apply updates if any
        if (Object.keys(updates).length > 0) {
            this.props.record.update(updates);
            
            // Handle country_id field separately if it exists (Many2one field)
            if ('country_id' in fields && addressComponents.country_code) {
                this.updateCountryField(addressComponents.country_code, addressComponents.country);
            }
        }
    }

    async updateCountryField(countryCode, countryName) {
        try {
            // Search for country record by ISO code
            const country = await this.orm.searchRead(
                'res.country',
                [['code', '=', countryCode.toUpperCase()]],
                ['id', 'name']
            );

            if (country && country.length > 0) {
                // Odoo 19 reads a many2one value as { id, display_name }; the
                // 17-era [id, name] pair resolves to undefined and clears the field.
                this.props.record.update({
                    country_id: { id: country[0].id, display_name: country[0].name }
                });
            } else {
                console.warn(`Country not found for code: ${countryCode}`);
            }
        } catch (error) {
            console.error('Error updating country field:', error);
        }
    }

    async checkGeofenceStatus(lat, lng) {
        /**
         * Check geofence status in real-time and notify CX agent.
         * This provides immediate feedback so agents can inform customers
         * about service area coverage before completing registration.
         */
        try {
            const result = await this.orm.call(
                'sale.depot',
                'get_depot_info_for_location',
                [lat, lng]
            );

            if (result.in_geofence) {
                // Customer is within service area
                this.notification.add(
                    `✓ Location verified! Customer is within ${result.depot_name} service area. Phone verification will be required.`,
                    {
                        title: '✓ Service Area Confirmed',
                        type: 'success',
                        sticky: false,
                    }
                );
            } else {
                // Customer is outside service area
                this.notification.add(
                    'This location is outside our current service areas. Customer cannot be registered for service at this time, but their information will be recorded for future expansion planning and analytics.',
                    {
                        title: '⚠ Outside Service Area',
                        type: 'warning',
                        sticky: true,
                    }
                );
            }
        } catch (error) {
            console.error('Geofence check failed:', error);
            // Don't show error to user - geofence check is supplementary
        }
    }

    async loadDepotGeofences() {
        /**
         * Load all depot geofence boundaries and display them on the map.
         * This helps CX agents visualize service area coverage.
         */
        try {
            // Fetch all depots with polygon boundaries
            const depots = await this.orm.searchRead(
                'sale.depot',
                [['polygon_boundaries', '!=', false]],
                ['name', 'polygon_boundaries']
            );

            if (!depots || depots.length === 0) {
                console.log('No depot geofences found to display');
                return;
            }

            // Clear existing polygons
            this.geofencePolygons.forEach(polygon => polygon.setMap(null));
            this.geofencePolygons = [];

            // Draw each depot's geofence
            depots.forEach(depot => {
                try {
                    const boundaries = JSON.parse(depot.polygon_boundaries);

                    if (boundaries && boundaries.length > 0) {
                        const coords = boundaries[0];

                        // Convert to Google Maps LatLng format
                        const paths = coords.map(coord => ({
                            lat: coord[1],  // latitude is second element
                            lng: coord[0]   // longitude is first element
                        }));

                        // Create polygon
                        const polygon = new google.maps.Polygon({
                            paths: paths,
                            strokeColor: '#2563eb',  // Blue stroke
                            strokeOpacity: 0.8,
                            strokeWeight: 2,
                            fillColor: '#3b82f6',    // Lighter blue fill
                            fillOpacity: 0.15,
                            map: this.map
                        });

                        // Add click listener to show depot info
                        polygon.addListener('click', (event) => {
                            if (this.depotInfoWindow) {
                                this.depotInfoWindow.close();
                            }
                            this.depotInfoWindow = new google.maps.InfoWindow({
                                content: `<div style="padding: 8px;"><strong>${depot.name}</strong><br/><small>Service Area Boundary</small></div>`,
                                position: event.latLng
                            });
                            this.depotInfoWindow.open(this.map);
                        });

                        this.geofencePolygons.push(polygon);
                    }
                } catch (error) {
                    console.warn(`Failed to parse geofence for depot ${depot.name}:`, error);
                }
            });

            console.log(`Loaded ${this.geofencePolygons.length} depot geofences`);
        } catch (error) {
            console.error('Failed to load depot geofences:', error);
        }
    }

    async _getGMapAPIKey() {
                if (!this._gmapApiKey) {
                    this._gmapApiKey = await this.orm.call("ir.config_parameter", "get_param", [
                                    "google_api_key"
                                ]);
                }
                return this._gmapApiKey;
            }


}


export const addressAutocompleteGmap = {
    component: AddressAutocompleteGmap,
    supportedTypes: ["char"],
    supportedOptions: [
        {
            label: _t("Latitude"),
            name: "latitude",
            type: "char",
            isRelationalField: false,
            help: _t(
                "Latitude Field"
            ),
        },
        {
            label: _t("Longitude"),
            name: "longitude",
            type: "char",
            isRelationalField: false,
            help: _t(
                "Longitude Field"
            ),
        },
        {
            label: _t("NE Latitude"),
            name: "ne_latitude",
            type: "char",
            isRelationalField: false,
            help: _t(
                "North-East Latitude Field"
            ),
        },
        {
          label: _t("NE Longitude"),
          name: "ne_longitude",
          type: "char",
          isRelationalField: false,
          help: _t(
              "North-East Longitude Field"
          ),
        },
        {
            label: _t("SW Latitude"),
            name: "sw_latitude",
            type: "char",
            isRelationalField: false,
            help: _t(
                "South-West Latitude Field"
            ),
        },
        {
            label: _t("SW Longitude"),
            name: "sw_longitude",
            type: "char",
            isRelationalField: false,
            help: _t(
                "South-West Longitude Field"
            ),
        }


    ],
    relatedFields: ({ options }) => {
        const relatedFields = [{ name: "display_name", type: "char" }];
        if (options.latitude) {
            relatedFields.push({ name: options.latitude, type: "char", readonly: false });
        }
        if (options.longitude) {
            relatedFields.push({ name: options.longitude, type: "char", readonly: false });
        }
        if (options.ne_latitude) {
            relatedFields.push({ name: options.ne_latitude, type: "char", readonly: false });
        }
        if (options.ne_longitude) {
            relatedFields.push({ name: options.ne_longitude, type: "char", readonly: false });
        }
        if (options.sw_latitude) {
            relatedFields.push({ name: options.sw_latitude, type: "char", readonly: false });
        }
        if (options.sw_longitude) {
            relatedFields.push({ name: options.sw_longitude, type: "char", readonly: false });
        }
        return relatedFields;
    },
     extractProps({ options }){
            return {
                    LatField : options.latitude,
                    LngField : options.longitude,
                    NELatField : options.ne_latitude,
                    NELngField : options.ne_longitude,
                    SWLatField : options.sw_latitude,
                    SWLngField : options.sw_longitude,

            }

     },

};

registry.category("fields").add("address_autocomplete_gmap_widget", addressAutocompleteGmap);